# cas-camera

Lets a user ask a unit's Teltonika DualCam for a photo or a video from the platform. Internal service: no published
port, nginx proxies `/camera-api/`. The file itself arrives through Traccar and shows up in the unit's gallery.

## Why a service

Most users have `limitCommands` in Traccar, so they cannot send custom commands, and a video request carries its own
date. Lifting that flag would let them send ANY command to the unit. This service checks the caller's session and
access to the unit, accepts only "photo" or "video" with validated values, and builds the `camreq` command itself.

Anyone who can see the unit can ask, `readonly` users included. Link viewers (temporary users) cannot.

## Provision (once, by an operator)

1. In Traccar create a dedicated technical user: NOT an administrator, WITHOUT `readonly` and WITHOUT `limitCommands`.
2. Link to it ONLY the units that have a DualCam.
3. Generate an API token for it and store it in `cas-camera/.env` (never commit it) as `CAMERA_TRACCAR_TOKEN`.
   Do not use an administrator's token: whoever read it would control the whole Traccar.
4. List the Traccar ids of those units in `CAMERA_DEVICE_IDS`. A unit that is not listed never offers the feature.

By default a unit offers photo and video of both cameras. A camera needs a memory card for video, not
for photos. Traccar device attributes change it: `camera.photo` and `camera.video`, with `front`, `rear`, `front,rear`
or `none`.

## API

| Request | Answer |
|---|---|
| `GET /camera-api/units/:id` | Cameras offered and the current request, if any |
| `POST /camera-api/units/:id/requests` | `{kind, cameras, from, duration}`; one request at a time per unit |

Requests are kept in memory: after a restart the file still arrives, only its progress is lost.

## Environment variables

| Variable | Default | Notes |
|---|---|---|
| `CAMERA_TRACCAR_TOKEN` | (empty) | Token of the technical user. Empty: no unit offers the feature |
| `CAMERA_DEVICE_IDS` | (empty) | Comma-separated Traccar ids of the units with a camera |
| `CAMERA_PUBLIC_URL` | `https://gps.castecnologia.com.ar` | Browser writes must come from this exact origin |
| `TRACCAR_URL` | `http://traccar-app:8082` | Set in compose |
| `PORT` | `3000` | |
