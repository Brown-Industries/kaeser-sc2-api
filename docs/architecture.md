# Architecture and Runtime Behavior

This service is a NestJS API that reads data from a KAESER SIGMA CONTROL 2
controller and exposes the result over HTTP and, optionally, MQTT. The compressor
side is not a documented public REST API. The service talks to the controller's
KAESER CONNECT web interface by posting command payloads to `/json.json` and by
refreshing the web session through `/login.html`.

## Runtime Shape

- `src/main.ts` starts the app on port `3004`, sets the global prefix to `api`,
  enables URI versioning with default version `1`, and hosts Swagger at `/api`.
- `src/app.module.ts` loads `config/kaeser_sc2.env`, logging, scheduling,
  automapper, the maintenance module, the task scheduler, and MQTT support.
- `src/modules/maintenance/maintenance.module.ts` registers the outbound
  `HttpModule` with `baseURL = KAESER_ADDRESS`, a 10 second timeout
  (`KAESER_TIMEOUT_MS`), keepalive
  agents, and `maxSockets: 1`. The one-socket limit matters because the
  controller can only handle a small number of concurrent requests.
- `src/warmup.service.ts` blocks application startup until `GET /login.html` on
  the compressor responds with HTTP 200. This currently assumes plain HTTP on
  port 80 and assumes `KAESER_ADDRESS` is set.

## Configuration

The app expects `config/kaeser_sc2.env`.

Required compressor settings:

```env
KAESER_ADDRESS=http://compressor.example.local
KAESER_USERNAME=readOnlyUser
KAESER_PASSWORD=readOnlyUserPass
```

Optional MQTT settings. MQTT is disabled unless all of these are set:

```env
MQTT_HOST=192.168.1.10
MQTT_PORT=1883
MQTT_USER=mqttUser
MQTT_PASS=mqttPass
MQTT_TOPIC_ROOT=kaeser-sc2-01
```

Optional logging:

```env
LOG_LEVEL=info
```

Optional tuning (defaults shown):

```env
KAESER_TIMEOUT_MS=10000       # per-request timeout to the controller
HEALTH_STALE_AFTER_SEC=300    # /api/v1/health returns 503 after this long without a good poll
HEALTH_EXIT_AFTER_SEC=900     # process exits after this long without a good poll; 0 disables
```

## HTTP Surface

With the global prefix and URI versioning, the runtime routes are expected under
`/api/v1`.

| Route | Behavior |
| --- | --- |
| `GET /api/v1` | Liveness check returning `I'm alive!`. |
| `GET /api/v1/health` | Polling health as JSON. 503 when MQTT polling is configured and no compressor poll has succeeded within `HEALTH_STALE_AFTER_SEC`. The Docker image's `HEALTHCHECK` calls it. |
| `GET /api/v1/maintenance` | Aggregate data selected by the `data` query parameter. |
| `GET /api/v1/maintenance/logout` | Sends the compressor session logout command. |
| `GET /api/v1/maintenance/version` | Reads controller and compressor version metadata. |
| `GET /api/v1/maintenance/general` | Reads a hard-coded general data payload. |
| `GET /api/v1/maintenance/maintenance-timers` | Reads maintenance intervals and remaining hours. |
| `GET /api/v1/maintenance/messages` | Reads operational, warning, fault, diagnostic, and system messages returned by the controller. |
| `GET /api/v1/maintenance/led-data` | Reads front-panel style LED state. |

The aggregate `GET /maintenance` endpoint returns an empty object unless `data`
is provided. The validator currently accepts enum keys, not enum values. Example:

```text
GET /api/v1/maintenance?data=Operational&data=Messages
```

Known aggregate keys:

- `Operational`
- `Maintenance`
- `OperatingHours`
- `IO_Module`
- `Messages`

## Compressor Session Flow

`AuthRefreshInterceptor` owns the outbound controller session.

1. It hashes `KAESER_USERNAME + ':user@sc2:' + KAESER_PASSWORD`.
2. Outbound requests receive JSON content type plus unit preference cookies.
3. If a compressor response looks unauthenticated, the interceptor calls
   `/login.html?...` with `Username`, `Session-Auth`, and SC2 cookies.
4. It parses `Session-Id` and `Session-Key` from `Set-Cookie`, derives a new
   `Session-Auth`, stores it, and replays the original request.
5. Connection errors (`ECONNRESET`, `ECONNREFUSED`, `EHOSTUNREACH`,
   `ENETUNREACH`, `ETIMEDOUT`, `ECONNABORTED`, `EAI_AGAIN`, `ENOTFOUND`) or an
   over-session-limit login response block outbound requests for 60 seconds.

The README warning about one service instance per compressor user comes from
this session behavior. The controller can reject concurrent use of the same
account and force a cooldown.

## Data Flow

`MaintenanceService` is the only service that talks to `/json.json`. It builds
SC2 command envelopes and maps `response.data['3']` into DTOs:

- `OperationalDto` reads power state, compressor state, start mode, pressure,
  inlet temperature, outlet temperature, motor temperature, and last power
  change.
- `MaintenanceTimerDto` reads service intervals and remaining hours for oil
  filter, oil separator, oil change, air filter, valve inspection,
  belt/coupling, compressor motor bearing lubrication, bearing change, fan motor
  bearing, and annual maintenance due date.
- `OperatingHoursDto` reads compressor, on-load, motor, compressor block, and
  SIGMA CONTROL operating hours.
- `IOMDto` reads `data['3']['iom1']['dis']` as boolean digital inputs and
  `data['3']['iom1']['airs']` as analog output/raw values.
- `MessagesDto` reads report records containing report type, timestamp, ID, and
  message text.
- `QuickStatusDto` reads LED `State` values for power, idle, load, error,
  voltage error, maintenance, remote, and clock.

## MQTT Behavior

If MQTT is configured, `MqttService` publishes retained QoS 1 messages under
`${MQTT_TOPIC_ROOT}/<subtopic>`.

| Schedule | Topic suffix | Payload wrapper |
| --- | --- | --- |
| Every second | `operational-data` | `{ "operational-data": ... }` |
| Every 10 seconds | none | Session keepalive via `bumpSession()` |
| Every minute | `maintenance-timers` | `{ "maintenance-timers": ... }` |
| Every minute | `messages` | `{ "messages": ... }` |
| Every minute | `operating-hours` | `{ "operating-hours": ... }` |
| Every minute | `led-data` | `{ "led-data": ... }` |

Scheduled jobs run only while the client is connected to the broker, and each
job runs one request at a time, never queueing behind a hung one.

`${MQTT_TOPIC_ROOT}/status` is retained and carries `{ "state": "online" }` or
`{ "state": "offline" }`:

- The MQTT Last Will publishes `offline` if the service drops off the broker.
- A failed operational poll publishes `offline`. Polling then retries with
  back-off (1 s doubling to 60 s, on top of the interceptor's 60 second block)
  and publishes `online` on the first good poll. The broker connection is
  tracked separately, so a compressor outage never stops the retries.
- On every broker (re)connect the service republishes the current state.

If MQTT is configured and no poll has succeeded for `HEALTH_EXIT_AFTER_SEC`, the
process exits so Docker's restart policy starts a fresh one. This is a backstop
for failures the back-off does not cover.

## Compatibility Notes

- Some public response names are misspelled in code and examples. `maintence`,
  `MaintenceTimerData`, and `oilSeperator` should be treated as existing API
  contract names unless a breaking-change migration is planned.
- DTO date parsing strips `AM` and `PM` before calling `new Date(...)`.
  Maintenance dates are assumed to be `MM/DD/YY`.
- `GET /maintenance/logout` sends a controller logout command, but the cached
  interceptor session fields are not explicitly cleared.
- Before 0.3.3 a single failed operational poll cleared the same flag that meant
  "MQTT connected", which stopped every scheduled job until a restart (63 days
  of missing telemetry from 2026-10-19; platform-meta#183).
