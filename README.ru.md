<p align="center">
  <strong>Русский</strong> ·
  <a href="README.md">English</a>
</p>

<h1 align="center">browse2script</h1>

<p align="center"><strong>Превращает реальный сценарий в браузере в понятный план реализации.</strong></p>

<p align="center">
  <img alt="Node.js 22+" src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&amp;logoColor=white">
  <img alt="Без зависимостей" src="https://img.shields.io/badge/dependencies-0-brightgreen">
  <img alt="MIT License" src="https://img.shields.io/badge/license-MIT-blue">
  <img alt="Тесты включены" src="https://img.shields.io/badge/tests-included-brightgreen">
  <img alt="Статус beta" src="https://img.shields.io/badge/status-beta-orange">
</p>

---

`browse2script` — скилл для AI-агентов. Он доводит пользователя до чистого браузера, записывает, что тот реально делает, снимает API-запросы и JS-бандлы, а затем превращает сессию в план реализации, который можно проверить и поправить.

Без кодогенератора. Без `npm install`. Без сборки. Финальный скрипт агент пишет сам на стеке пользователя.

## Зачем

Панель Network показывает трафик. Запись экрана показывает пиксели. Ни то, ни другое не отвечает на вопрос: **какой клик вызвал какой запрос** и **что именно должен повторять скрипт**.

`browse2script` снимает оба слоя и связывает их:

- клики, ввод, select, загрузка файлов, клавиши, скролл, SPA history
- HTTP-запросы и ответы: тела, заголовки, auth, тайминги, редиректы
- WebSocket handshake и каждый кадр
- cookies, localStorage/sessionStorage, console, exceptions, диалоги, скачивания
- стабильные локаторы, роли, accessible names и DOM-контекст для каждого действия
- JS/CSS-бандлы и API-пути, спрятанные внутри

Результат — **человекочитаемый план**, а не чёрный ящик с записью.

## Как это работает

```text
вопросы и авторизация
        │
        ▼
проверка окружения ──► установка браузера / браузер харнесса / HAR
        │
        ▼
запись сценария в чистом Chromium
        │
        ▼
анализ действий + HTTP + WebSocket + бандлов + auth
        │
        ▼
plan.md ──► пользователь подтверждает / правит
        │
        ▼
выбор подхода + языка + места
        │
        ▼
агент пишет скрипт ──► проверка по захвату
```

Скилл backend-agnostic: Chromium + CDP — референсный рекордер, но браузер харнесса или HAR-экспорт могут дать данные для того же анализа.

## Что получается

| Артефакт | Назначение |
|---|---|
| `analysis/plan.md` | **Главный экран ревью.** Действия пользователя, шаги скрипта, action→API map, API/бандлы, anti-bot сигналы, переменные, правки, подходы, проверка. |
| `analysis/report.md` | Эндпоинты, WebSockets, auth, replayability, пробелы. |
| `analysis/flow.json` | Машиночитаемая спека replay. |
| `analysis/actions.json` | Семантические шаги с локаторами и деталями элементов. |
| `analysis/requests.json` | Хронологический список replay-запросов (mode 0600). |
| `analysis/inventory.json` | Нормализованные эндпоинты и статистика. |
| `analysis/timeline.json` | Общий таймлайн действий и сети. |
| `analysis/websockets.json` | Сгруппированные WebSocket-кадры. |
| `analysis/bundles/` | Извлечённые JS/CSS и API-пути. |
| `analysis/secrets.env` | Найденные креды (mode 0600, git-ignored). |

Пример: [`examples/plan.md`](examples/plan.md).

## Требования

- **Node.js 22+** — используются встроенные `WebSocket`, `fetch`, `fs`.
- Chromium-браузер для встроенного рекордера:
  - Google Chrome
  - Chromium
  - Microsoft Edge
  - Brave
- Firefox и Safari встроенный backend не поддерживает.

Никакого `npm install`, сборки и runtime-зависимостей.

## Установка

### Как скилл OpenCode

```bash
git clone https://github.com/Neoruzzz/browse2script ~/Projects/browse2script
ln -s ~/Projects/browse2script ~/.config/opencode/skills/browse2script
```

OpenCode ищет скиллы в `~/.config/opencode/skills/`. В папке должен быть `SKILL.md`.

### Как скилл Claude Code

```bash
git clone https://github.com/Neoruzzz/browse2script ~/.claude/skills/browse2script
```

Или сделай симлинк, как выше.

Windows: скопируй или склонируй папку в `%USERPROFILE%\.claude\skills\browse2script` или `%USERPROFILE%\.config\opencode\skills\browse2script`; симлинк не обязателен.

### Из исходников

```bash
git clone https://github.com/Neoruzzz/browse2script
cd browse2script
node scripts/browse2script.js doctor
```

Если скилл установлен вне репозитория, задай `SKILL_DIR` — папку с `SKILL.md` — и вызывай CLI по полному пути:

```bash
SKILL_DIR="$HOME/.config/opencode/skills/browse2script"
node "$SKILL_DIR/scripts/browse2script.js" doctor
```

Windows PowerShell:

```powershell
$SkillDir = "$HOME\.claude\skills\browse2script"
node "$SkillDir\scripts\browse2script.js" doctor
```

### Браузер

Если `doctor` не нашёл браузер:

```bash
node scripts/browse2script.js setup
```

Команда выведет инструкции для Windows, macOS и Linux, а также fallback через Chromium от Playwright:

```bash
npx playwright install chromium
export B2S_CHROME="$HOME/.cache/ms-playwright/chromium-*/chrome-linux/chrome"
```

Путь нужно раскрыть; `*` — заглушка.

## Быстрый старт

```bash
# 1. проверка окружения
node scripts/browse2script.js doctor

# 2. запись в чистом браузере
node scripts/browse2script.js record --out ./b2s-runs/my-flow

# 3. пользователь делает сценарий в отдельном окне
#    когда закончил, агент создаёт:
#    ./b2s-runs/my-flow/stop

# 4. анализ
node scripts/browse2script.js analyze --in ./b2s-runs/my-flow

# 5. смотрим plan.md с пользователем, правим

# 6. выбор подхода
node scripts/browse2script.js approaches --in ./b2s-runs/my-flow/analysis
```

Команды выше — для запуска из репозитория. Для установленного скилла замени `node scripts/browse2script.js` на `node "$SKILL_DIR/scripts/browse2script.js"`.

`--out` остаётся относительным проекта пользователя. Рекордер пишет `ready.json`, когда реально запустился, и `.gitignore` в папку прогона.

## Подходы к реализации

HTTP намного дешевле масштабируется, чем запуск браузеров. Скилл выбирает самый дешёвый уровень, который проходит детект сайта, а не самый «точный» по умолчанию.

| Детект / сценарий | Подход по умолчанию |
|---|---|
| Низкий; без действий | Простой HTTP: `requests`, Node `fetch`, Rust `reqwest` |
| Средний; без JS-челленджа | Compatibility HTTP: browser-like TLS/headers, стабильный egress, rate limits (`curl-cffi`, `tls-client`) |
| Высокий; JS challenge / anti-bot | Browser automation: Playwright или реальный браузер |
| Действия / WebSockets | Browser automation или hybrid, если браузер нужен только для auth |
| Auth/challenge + массовый API | Hybrid: браузер получает сессию, HTTP масштабируется |

## Реальность anti-bot

Только авторизованная автоматизация и отладка. Универсального обхода нет. Скилл объясняет лестницу эскалации, а не обещает магию:

- **Cloudflare** — browser-like TLS может снизить ложные срабатывания на базовых проверках; managed challenge/Turnstile требует браузер или ручное решение; `cf_clearance` привязан к IP + UA + сессии.
- **DataDome** — важны IP score, fingerprint и поведение; помогают стабильный egress, консистентные заголовки и низкий rate; для челленджа — браузер/hybrid.
- **CAPTCHA** — ручное решение надёжно; официальные test keys для разработки; авторизованный провайдер только если пользователь принимает стоимость и условия.
- **IP score** — datacenter хуже residential/mobile; держи geo/сессию консистентными, не ротируй агрессивно.

Подробнее: [`references/anti-bot.md`](references/anti-bot.md).

## Как работает агент

Скилл — это протокол, а не туториал. `SKILL.md` задаёт инварианты, фазы и матрицы решений; `references/` — примеры и глубокие заметки.

| Фаза | Что делает агент |
|---|---|
| Intake | Определяет сценарий, авторизацию, login/2FA/CAPTCHA, политику секретов. |
| Environment | Запускает `doctor`/`setup` или использует браузер/HAR харнесса. |
| Capture | Запускает `record` асинхронно, ждёт `ready.json`, инструктирует пользователя, останавливает по сигналу. |
| Analyze | Читает `plan.md`, `report.md`, `flow.json`; резюмирует, не вываливает JSON. |
| Confirm | Использует question-тул харнесса или чат; применяет правки в `flow.json` и `plan.md`. |
| Approach | Выбирает уровень детекта, язык и место. |
| Implement | Пишет скрипт вручную по захвату. |
| Verify | Запускает, если возможно, и честно говорит, что проверено, а что нет. |

## CLI

| Команда | Назначение |
|---|---|
| `doctor` | Проверить Node, WebSocket, fetch, temp и браузер. |
| `setup` | Показать установку и troubleshooting под текущую ОС. |
| `record --out DIR` | Начать запись в чистом Chromium. Stop-файл по умолчанию `DIR/stop`, готовность — `DIR/ready.json`. |
| `analyze --in PATH` | Анализ папки прогона, `session.jsonl` или HAR. |
| `approaches --in DIR` | Показать уровень детекта, scaling note и рекомендации. |

Полезные флаги `record`: `--headless`, `--screenshots`, `--dom-snapshots`, `--port`, `--url`, `--duration`, `--stop-file`, `--actions 0`.

`analyze` пишет `plan.md`, `report.md`, `flow.json`, `actions.json`, `inventory.json`, `timeline.json`, `requests.json`, `websockets.json`, бандлы и секреты. `--secrets 0` отключает запись кредов.

## Пример плана

Короткий фрагмент из [`examples/plan.md`](examples/plan.md):

```text
## Action → API map

| # | Action | Request | Status |
|---|---|---|---|
| 1 | goto   | GET /login                  | 200 |
| 4 | click  | POST /api/auth/login       | 200 |
| 5 | click  | GET /api/reports           | 200 |
| 6 | select | GET /api/reports?range=30d | 200 |
```

В плане также есть бандлы/API-пути, anti-bot сигналы, переменные, правки пользователя, подходы и чеклист проверки.

## Архитектура

```text
scripts/
  browse2script.js          CLI: doctor, setup, record, analyze, approaches
  lib/
    platform.js             определение ОС/браузера, свободный порт, temp-профиль
    cdp.js                  минимальный CDP-клиент на встроенном WebSocket
    capture.js              network + WebSocket + запись действий
    page-agent.injected.js  in-page агент семантических действий
    analyze.js              корреляция, inventory, секреты, report, plan
    approaches.js           рекомендации по детекту/масштабированию
    setup.js                кроссплатформенная установка
    har.js                  импорт HAR
    args.js, util.js        хелперы
references/
  concept.md                backend-agnostic pipeline
  install.md                установка, headless, Docker
  interview.md              примеры вопросов
  harness-tools.md          паттерны question-тулов
  approaches.md             tradeoff'ы подходов
  anti-bot.md               авторизованная обработка и stop conditions
  writing-script.md         ручная реализация
test/
  fixture-server.js         локальное приложение с API и WebSocket echo
  smoke.js                  e2e record/analyze/plan
  har-smoke.js              импорт HAR
  cli-smoke.js              CLI-тест
examples/
  plan.md                   sanitized пример
```

## Тесты

```bash
npm test
```

Тесты поднимают headless Chromium, делают реальные mouse/keyboard события через CDP, записывают HTTP/WebSocket/действия/DOM snapshots, анализируют сессию, проверяют `plan.md`, импортируют HAR и прогоняют CLI.

## Безопасность и приватность

- `b2s-runs/` в `.gitignore`; рекордер также пишет `.gitignore` в папку прогона и в `b2s-runs/`.
- Захваты содержат cookies, токены и персональные данные. Держи их локально.
- `secrets.env`, `requests.json` и `playwright-storage-state.json` пишутся с mode 0600.
- В отчётах креды маскируются.
- Никогда не коммить `b2s-runs/`, `secrets.env` и HAR с кредами.
- Записывай только свои сайты или сайты, на автоматизацию которых есть разрешение.

Подробнее: [`SECURITY.md`](SECURITY.md).

## Ограничения

- Запись действий начинается после подключения рекордера; навигацию делай после старта.
- Cached/streamed/canceled/cross-origin ответы могут быть без тела.
- Значения паролей не читаются; если login-запрос раскрывает пароль, он сохраняется как `B2S_BODY_PASSWORD`.
- Локаторы в iframe/shadow DOM могут требовать ручной правки; информация о фрейме собирается.
- Инжектированный page-agent может детектироваться агрессивным anti-bot.
- HTTP replay может ломаться из-за TLS-фингерпринта, JS-челленджей и короткоживущих токенов.
- HAR содержит запросы, но не действия; пользователь должен описать действия.
- Анализ бандлов статический: он находит строки, но не доказывает авторизацию.
- Это не гарантированный обход anti-bot. У Cloudflare/DataDome/CAPTCHA есть пределы; см. `references/anti-bot.md`.

## Контрибьютинг

Issues, тестовые сценарии и PR приветствуются. См. [`CONTRIBUTING.md`](CONTRIBUTING.md). Не прикладывай реальные креды и приватные захваты к issues.

## Лицензия

[MIT](LICENSE) © browse2script contributors
