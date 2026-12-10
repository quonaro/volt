# Volt — личный локальный форк

Это личный форк [LeulAria/volt](https://github.com/LeulAria/volt). Изменения делаются
для себя: удобство, свои UX-правки, локальные фиксы. Не нужно поддерживать
upstream-процессы, готовить релизы и встраиваться в чужой roadmap.

## Git и PR

- `origin` — свой форк (`quonaro/volt`), `upstream` — официальная репа.
- `main` — чистая копия `upstream/main`. Не коммитить в неё; обновление только
  `git switch main && git reset --hard upstream/main` (плюс `fetch upstream --tags`).
- Вся работа — в ветке `local`. Обновление: `git fetch upstream --tags --prune`,
  затем reset `main` и `git rebase main` в `local`. Пушить только `local` в
  `origin` (`git push --force-with-lease origin local`).
- В официальную репу никогда не пушить.
- PR в официальную репу — **только для реальных багов**, которые должны чиниться
  upstream. Перед созданием PR **всегда спрашивать пользователя**; самому PR не
  открывать. Вкусовые UX-правки и фичи остаются в `local`.

## Сборка и установка

Только через `lota` (см. `lota.yml`):

- `lota build dev` — быстрый `out/` (Oxc, ~6 с); запуск из исходников: `./scripts/code.sh`.
- `lota build prod` — пакет в `../VSCode-linux-x64` (сам поднимает Node из `.nvmrc`).
- `lota install` — `build.prod` + установка в `~/.local/share/volt`, обновление
  `~/.local/bin/volt`, desktop-файла и иконки.

Не использовать `npm run compile`: он падает на известных чужих ошибках
(`voltTestController.ts` TS4094 и два старых цикла импортов `agentSurfaceHost` /
`workflowExpressions`). Это задокументировано в
`docs/dev-build-and-launch-pitfalls.md`; dev-путь — Oxc-транспиляция.

Не править трекнутые `product.json` / `package.json` ради локальной установки:
identity (имя, `.volt`, quality) прописывается в установленную копию внутри
`lota install`, а репозиторий остаётся чистым для rebase.
