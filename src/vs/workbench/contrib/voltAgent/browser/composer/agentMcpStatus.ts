/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener, append, $ } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IAgentRuntimeService, IVoltMcpServerStatus, OPEN_VOLT_SETTINGS_COMMAND_ID } from '../../../../services/voltRuntime/common/runtime.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import { IVoltMenuItem, showVoltMenu } from '../ui/menu/voltMenu.js';

/** The chip's host: where its servers come from. */
export interface IAgentMcpStatusHost {
	/** The folder whose MCP servers are shown: the chat's project (no root: the user's own files). */
	readonly root: () => URI | undefined;
}

/** A menu row: a configured server (informational) or the way to the settings. */
type McpPick = { readonly kind: 'server'; readonly name: string } | { readonly kind: 'configure' };

/** Where a server is, in words for the menu and the hover. */
function stateLabel(server: IVoltMcpServerStatus): string {
	switch (server.state) {
		case 'ready':
			return localize('voltAgent.mcpReady', "Connected");
		case 'connecting':
			return localize('voltAgent.mcpConnecting', "Connecting…");
		case 'error':
			return server.needsAuth
				? localize('voltAgent.mcpNeedsAuth', "Needs sign-in")
				: localize('voltAgent.mcpFailed', "Failed");
		default:
			return localize('voltAgent.mcpConfiguredOnly', "Configured");
	}
}

function stateIcon(server: IVoltMcpServerStatus): ThemeIcon {
	switch (server.state) {
		case 'ready':
			return Codicon.passFilled;
		case 'connecting':
			return Codicon.loading;
		case 'error':
			return Codicon.warning;
		default:
			return Codicon.circleOutline;
	}
}

/**
 * The composer's MCP chip: how many configured MCP servers are up (`2/5`) and, on click, the list
 * with each one's state and the way to their settings. Servers start with the first run that needs
 * tools, so most of the time this is the only place the user sees them at all: the chip hides itself
 * when the project and the user have none configured.
 */
export class AgentMcpStatusChip extends Disposable {

	readonly element: HTMLButtonElement;

	private readonly countEl: HTMLElement;
	private readonly store = this._register(new DisposableStore());
	private servers: readonly IVoltMcpServerStatus[] = [];
	private generation = 0;
	private disposed = false;

	constructor(
		private readonly options: IAgentMcpStatusHost,
		@IAgentRuntimeService private readonly runtime: IAgentRuntimeService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@ICommandService private readonly commandService: ICommandService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.element = $('button.volt-agent-mcp') as HTMLButtonElement;
		this.element.type = 'button';
		this.element.classList.add('hidden');
		this.store.add(addDisposableListener(this.element, 'click', e => {
			e.preventDefault();
			e.stopPropagation();
			this.showMenu();
		}));
		this.element.appendChild(renderIcon(Codicon.plug));
		append(this.element, $('span.volt-agent-mcp-label')).textContent = localize('voltAgent.mcpName', "MCP");
		this.countEl = append(this.element, $('span.volt-agent-mcp-count'));
		this._register({ dispose: () => this.disposed = true });
		this.render();
	}

	/** Re-reads the configured servers and their state. Starts nothing. */
	refresh(): void {
		if (this.disposed) {
			return;
		}
		const generation = ++this.generation;
		const root = this.options.root();
		void this.runtime.listMcpServers(root).then(servers => {
			if (this.disposed || generation !== this.generation) {
				return;
			}
			this.servers = servers;
			this.render();
		}, err => this.logService.trace('[volt mcp] could not list the servers', err));
	}

	private render(): void {
		const total = this.servers.length;
		this.element.classList.toggle('hidden', total === 0);
		const ready = this.servers.filter(server => server.state === 'ready').length;
		const failed = this.servers.filter(server => server.state === 'error').length;
		if (!total) {
			this.countEl.textContent = '';
			setAgentTooltip(this.element, undefined);
			return;
		}
		// Servers a CLI agent reads itself (OpenCode, Claude Code) never connect through Volt, so the
		// chip stands for the configured set: `2/5` once some are connected, else the count itself.
		this.countEl.textContent = ready ? `${ready}/${total}` : String(total);
		this.element.classList.toggle('has-error', failed > 0);
		this.element.classList.toggle('all-ready', failed === 0 && ready === total);
		const summary = failed
			? localize('voltAgent.mcpSummaryFailed', "MCP servers: {0} of {1} connected, {2} failed", ready, total, failed)
			: ready
				? localize('voltAgent.mcpSummary', "MCP servers: {0} of {1} connected", ready, total)
				: localize('voltAgent.mcpSummaryConfigured', "MCP servers: {0} configured for this project", total);
		this.element.setAttribute('aria-label', summary);
		setAgentTooltip(this.element, summary);
	}

	private showMenu(): void {
		const root = this.options.root();
		void this.runtime.listMcpServers(root).then(servers => {
			this.servers = servers;
			this.render();
			const items: IVoltMenuItem<McpPick>[] = servers.map(server => ({
				id: `mcp:${server.name}`,
				label: server.name,
				detail: `${server.scope === 'project' ? localize('voltAgent.mcpScopeProject', "project") : localize('voltAgent.mcpScopeUser', "user")} · ${stateLabel(server)}`,
				keywords: `${server.state} ${server.scope} mcp`,
				icon: stateIcon(server),
				busy: server.state === 'connecting',
				tooltip: server.error,
				data: { kind: 'server', name: server.name },
			}));
			showVoltMenu<McpPick>(this.contextViewService, {
				anchor: this.element,
				position: 'above',
				gap: 6,
				width: 320,
				className: 'volt-agent-mcp-menu',
				ariaLabel: localize('voltAgent.mcpMenu', "MCP Servers"),
				sections: [
					{
						id: 'servers',
						title: localize('voltAgent.mcpConfigured', "Configured for this project"),
						items,
						emptyMessage: localize('voltAgent.mcpNone', "No MCP servers configured. Add one in mcp.json or in Settings."),
					},
					{
						id: 'actions',
						items: [{
							id: 'configure',
							label: localize('voltAgent.mcpConfigure', "MCP Settings…"),
							icon: Codicon.gear,
							data: { kind: 'configure' },
						}],
					},
				],
				onPick: item => {
					if (item.data.kind === 'configure') {
						void this.commandService.executeCommand(OPEN_VOLT_SETTINGS_COMMAND_ID);
					}
				},
			});
		}, err => {
			this.logService.trace('[volt mcp] could not list the servers', err);
			this.commandService.executeCommand(OPEN_VOLT_SETTINGS_COMMAND_ID);
		});
	}
}
