# cas-notify

Bridge between Traccar's HTTP SMS notificator and the WhatsApp Cloud API (Meta), with automatic SMS fallback.
Traccar keeps sending "SMS"; cas-notify decides per user how the alert is delivered. No runtime dependencies.

```
Traccar --POST {"to","message"}--> cas-notify --opted in? --yes--> WhatsApp Cloud API (template)
                                        |                              | fails
                                        +--no / not configured / lookup failed--> SMS gateway (FALLBACK_SMS_URL)
                                                                       | fails too -> HTTP 502 to Traccar
```

A user is opted in when a Traccar user with that phone (digits only) owns at least one notification with
`attributes.channel == "whatsapp"`. The map is read through the Traccar REST API and cached (`OPT_IN_CACHE_SECONDS`).

Endpoints: `POST /` and `POST /sms` (require `Authorization: INBOUND_TOKEN`), `GET /health`.
Logs are one-line JSON; phones are masked to the last 4 digits, tokens are never logged.

## Traccar configuration

```
SMS_HTTP_URL=http://cas-notify:3000/
SMS_HTTP_AUTHORIZATION=<INBOUND_TOKEN>
SMS_HTTP_TEMPLATE={"to": "{phone}", "message": "{message}"}
```

Set `FALLBACK_SMS_URL` / `FALLBACK_SMS_AUTHORIZATION` to the values Traccar used before.

## Environment variables

See [.env.example](.env.example); every variable is documented there. Copy it to `.env`.

## Meta setup checklist

1. Meta Business account, verified, with a WhatsApp Business Account (WABA) and a registered phone number.
2. Copy the **phone number ID** to `WA_PHONE_NUMBER_ID`.
3. Create a **system user** and generate a permanent token with `whatsapp_business_messaging` and
   `whatsapp_business_management`; assign the WABA to it. Put it in `WA_TOKEN`.
4. Create a **UTILITY** template named `cas_alerta`, language `es_AR`, body `Alerta CAS GPS: {{1}}`, and wait for approval.
5. Send a test from the CAS GPS app (test notification button) and check `docker logs cas-notify`.

## Development

```
npm install
npm test        # compiles and runs node:test suites, no network
npm run build
```

Deploy with the compose profile: `docker compose -f docker-compose.server.yml --profile notify up -d --build notify`.
