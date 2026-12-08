# LetsTune (Windows)

Клиент LetsTune для Windows: подключение к серверам LetsTune по протоколам **CSQTT 2.5** и **SRTP** через **DION** (TURN-релеи), с управлением профилями и серверами.

Основано на открытом проекте [VBridge](https://github.com/prodject/VBridge) (GPL-3.0): протокольное ядро и серверная часть взяты оттуда.

## Возможности

- Профили: импорт `vbridge://`, `csqtt://`, SRTP-конфигов WireGuard; экспорт ссылки.
- Подключение CSQTT 2.5 и SRTP через DION.
- Серверы: установка/обновление SRTP и CSQTT по SSH, тюнинг сервера, управление клиентами (каждому устройству свой ключ и IP), веб-панель CSQTT.
- Тёмная и светлая темы, запуск с Windows, сворачивание в трей.
- Проверка обновлений через GitHub Releases.

## Требования

- Windows 10/11, 64-bit.
- Права администратора (создание VPN-адаптера Wintun и настройка маршрутов).

## Разработка

```bash
npm install
npm run dev
```

Go-мост (движок) собирается отдельно, нужен Go 1.26+:

```powershell
.\engine\build.ps1
```

## Сборка портативной версии

```bash
npm run dist
```

Результат: `dist\LetsTune-<версия>-portable.exe`.

## Замечания по ресурсам

- `wintun.dll` (Wintun) и `vbridge-engine.exe` кладутся в `engine/bin` и не хранятся в репозитории.
- Бинарник SRTP-сервера скачивается при установке с релиза [anton48/vk-turn-proxy](https://github.com/anton48/vk-turn-proxy) и проверяется по SHA-256.
- Бинарники CSQTT-сервера (Linux) не входят в репозиторий; они берутся из релизов VBridge.

## Лицензия

GPL-3.0. См. [LICENSE](LICENSE).

Основа проекта: VBridge, WireGuardKitGo/amneziawg, wireguard-go, CSQTT 2.5 (upstream `pkg/csqtt25`), Wintun.

## Сообщество

Telegram-канал: https://t.me/lets_tune
