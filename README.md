# Наблюдаемость каталога оборудования и Mattermost

Практическая работа №6. Prometheus собирает метрики Linux VM Docker Desktop, контейнеров двух учебных стеков и PostgreSQL каталога. Grafana использует локальный Prometheus и доставляет уведомления в Mattermost по его внутренней сети.

## Запуск

1. Запустите сохранённые Compose-проекты каталога и Mattermost. Мониторинг подключается к сетям `thelofila-romanov-practice03_catalog_net` и `romanov-pr4_mattermost_network` как к внешним.
2. Создайте отдельную роль `exporter` по `monitoring/roles-exporter.sql`. Передайте пароль в `ROMANOV_EXPORTER_PASSWORD` для psql. Сценарий `monitoring/ci/verify-role.sql` проверяет назначение прав, включая привилегии, доступные через PUBLIC.
3. Подготовьте защищённый файл среды по `.env.example`. `MATTERMOST_WEBHOOK` использует токен входящего вебхука из Mattermost и имя сервиса `mattermost` в Docker-сети.
4. Запустите `docker compose --env-file PATH_TO_ENV -f monitoring/docker-compose.monitoring.yml up -d --wait`. Интерфейсы доступны на Windows-адресах `127.0.0.1:9090` и `127.0.0.1:3000`.
5. Для остановки выполните `docker compose --env-file PATH_TO_ENV -f monitoring/docker-compose.monitoring.yml stop`.

Grafana 11.1.0 отправляет запросы через интеграцию Slack с webhook Mattermost, который поддерживает этот формат. Интервал Prometheus — 15 секунд. Правила Grafana вычисляются каждые 20 секунд, pending — 15 секунд, group_wait — 5 секунд. Падение самого экспортера вычисляется по `up`. Состояние PostgreSQL проверяется по `pg_up`.

## Источники дашбордов

- [Node Exporter Full, 1860 rev. 46](https://grafana.com/grafana/dashboards/1860/)
- [Docker - cAdvisor Compute Resources, 21361 rev. 1](https://grafana.com/grafana/dashboards/21361-docker-cadvisor-compute-resources/). ID 11003 из методички в каталоге относится к другому продукту.
- [PostgreSQL Database, 9628 rev. 8](https://grafana.com/grafana/dashboards/9628/)

В шаблонах настроены общий источник, переменные и выборки для имён фактических целей. В PostgreSQL удалены фильтры по Kubernetes и добавлены сводные показатели доступности, соединений и транзакций. Дашборды устанавливаются из JSON. Node Exporter видит Linux VM, сетевые счётчики отражают интерфейсы его Linux-среды. Экспортеры не публикуют порты Windows. cAdvisor использует официальный образ с поддержкой используемого Docker Engine и containerd, а экспортёр PostgreSQL — доступный официальный тег v0.16.0.

Workflow разрешает развёртывание только из ветки monitoring в указанном приватном репозитории на выделенном self-hosted runner. В опубликованной работе доступны проверенные запуски.
