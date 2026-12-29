# Multi-Sensor Heating for Home Assistant

Room heating control for radiator thermostats (TRVs, built and tested for **Salus TRV-3 via
the Salus iT600 integration**, but any HA `climate` TRV works) using **extra temperature
sensors** placed higher in the room and **window sensors**.

TRVs sit next to the radiator near the floor, so their own reading is often not what the room
feels like. This integration decides *whether and how hard* to heat from all sensors in the
room and steers the TRV by writing a setpoint **above** its own reading (heat; bigger gap =
more heat) or **below** it (stop).

## Features

- One room = one TRV + any number of temperature sensors (Zigbee, Matter, Wi-Fi… any
  `sensor` with device class temperature) + any number of window/door sensors.
- **Room target** with a per-sensor **offset** (main control) and per-sensor **min/max safety
  range** (backup in case an offset is wrong).
- **Reference-first control**: a cold reference sensor requests heat even if an additional
  sensor is above max. A reference above max stops heating even if another sensor is cold.
  When the reference is neither cold nor above max, any additional sensor above max stops
  heating before a cold additional sensor can request it.
- **Hard min/max per sensor**: below min counts as a heating request; above max blocks
  heating unless the reference sensor itself is cold or below min.
- **Proportional heating**: `TRV setpoint = TRV temp + max(min boost, gain × deficit)`.
- **Opportunistic heating**: all rooms are assumed to share one boiler. While any room heats
  on its own sensors, an idle room whose reference sensor is below its target heats along
  (normal curve, normal stop rules) and stops as soon as no room calls for heat on its own.
- **Room mode** per room (selector on the dashboard and `select.<room>_mode`):

  | Mode | TRV | Controlled by this integration |
  |---|---|---|
  | **Heat** | HVAC `heat` (Salus: `Permanent Hold`), setpoint steered from the sensors | yes |
  | **Vacation** | HVAC `heat` at the vacation temperature, sensors ignored | yes |
  | **Off** | HVAC `heat` at the minimum setpoint (5 °C, valve closed) | yes, it stays off |
  | **Disabled** | left exactly as it is | no, nothing is sent or enforced |

  While a room is controlled its TRV is never switched off, only held at the minimum
  setpoint: both Salus integrations (leonardpitzu and Jordi-14) "switch off" a TRV3RF
  with `HoldType 7`, which it ignores (it keeps heating and the Salus app shows
  *Follow Schedule*). A TRV found in `off`, `auto` or any other preset is switched back to
  `heat` / `Permanent Hold`. TRVs exposing the Salus `Permanent Hold` preset are set via
  that preset, all others via HVAC mode `heat`. Disabling or deleting a room leaves its
  TRV as it is.
- **Window blocking and recovery**: any window open longer than 2 min (configurable) →
  TRV held at the minimum setpoint. After all windows close, an opening shorter than
  1 min resumes control immediately; otherwise the TRV stays at minimum for 5 min
  (1 min open), increasing linearly to 20 min (30 min open), capped at 20 min.
  Overlapping open contacts count as one opening; recovery survives HA restarts.
- **Vacation preset**: TRV holds a fixed temperature (default 10 °C), sensors ignored.
- **TRV child lock** (optional) plus automatic correction of manual setpoint changes.
- **Suggested offsets** computed from the last 24 h of data relative to a **reference sensor**.
- **Bundled dashboard**: overview tiles for every room and a room card with an offset/range
  editor, suggestions and a history chart. No extra HACS frontend cards required.
- Battery-friendly: TRV writes are rate-limited (default ≥ 3 min apart) and skipped when the
  current setpoint is already close enough.

## Installation

### HACS (custom repository)
1. HACS → ⋮ → *Custom repositories* → add `https://github.com/kuch4r/multisensor_heating`
   as type *Integration*.
2. Install **Multi-Sensor Heating**, restart Home Assistant.

### Manual
Copy `custom_components/multisensor_heating` into your HA `config/custom_components/`
directory and restart Home Assistant.

## Setup

Settings → Devices & services → **Add integration** → *Multi-Sensor Heating*. Add one entry per room:

1. **Room**: name and the TRV `climate` entity.
2. **Sensors**: extra temperature sensors, window/door sensors and optionally the TRV
   child-lock `lock` entity. The TRV's own temperature is always included.
3. **Reference sensor**: the sensor that best represents how the room feels. It is shown as
   the room temperature and offset suggestions are relative to it.
4. **Parameters**: defaults are fine to start with.

Use *Configure* on the entry later to add or remove sensors.

## Dashboard

The cards are loaded automatically. There are two ways to use them:

**Ready-made dashboard (recommended).** Settings → Dashboards → *Add dashboard* → *New
dashboard from scratch*. Open it, then ⋮ → *Edit dashboard* → ⋮ → *Raw configuration editor*
and replace the content with:

```yaml
strategy:
  type: custom:multisensor-heating
```

This creates an **Overview** page with a tile per room. Tapping a tile opens the room page.
New rooms appear automatically. Each tile has a mode selector (Heat / Vacation / Off / Disabled).
The **Vacation** button in the overview header switches every heated room to Vacation and back;
rooms that are Off or Disabled are not touched.

**As a card on your own dashboard.** To mix heating with other cards, edit any dashboard →
*Add card* → *Multi-Sensor Heating: Overview*. It has the same tiles, and with
`tap_action: details` (the default for newly added cards) tapping a room shows its offsets,
limits and chart inside the same card, with a back button. To show one room permanently, add
*Multi-Sensor Heating: Room*. In YAML:

```yaml
type: custom:multisensor-heating-overview-card
title: Heating
tap_action: details   # details | more-info (default if omitted) | navigate | none
show_vacation_toggle: true
---
type: custom:multisensor-heating-room-card
entry_id: <config entry id>   # or: room: Living room
show_chart: true
hours: 24
```

## How it works

For every sensor *i*:

```
effective_target_i = clamp(room_target + offset_i, min_i + h/2, max_i − h/2)
cold_i    : temp_i ≤ effective_target_i − h/2
reached_i : temp_i ≥ effective_target_i + h/2        (h = hysteresis, default 0.5 °C)
deficit   = max over sensors of (effective_target_i − temp_i)
```

In priority order:

1. reference sensor below **min** or cold → **heating** (`below_min` or `heating`), even
   when an additional sensor is above max;
2. reference sensor above **max** → **not heating** (`above_max`), even when an additional
   sensor is below min;
3. any additional sensor above **max** → **not heating** (`above_max`), including when
   another additional sensor is cold or below min;
4. any additional sensor below **min** or cold → **heating**;
5. every available sensor reached → **idle**; otherwise keep the previous state in the
   dead band. Unavailable sensors do not participate;
6. still idle, another room heats on its own sensors and the reference sensor is below its
   target → **heating** (`opportunistic`) until every sensor has reached its target, a
   stop rule applies, or no other room calls for heat anymore.

Heating: TRV setpoint = TRV temp + max(min boost 1 °C, gain × deficit). Idle: TRV setpoint =
TRV temp − stop margin (2 °C). Off, open windows and vacation ignore min/max.

Setpoints are rounded to 0.5 °C and clamped to 5–30 °C. Order of precedence: automation off →
TRV unavailable → window open/recovery → room off → vacation → normal control. If no sensor has data,
the TRV is set to the room target and a Repairs issue is raised.

Sensors, including the TRV itself, that have not reported for 120 min (configurable) are
ignored. Minimum must be ≤ maximum for every sensor's safety range. A window that blocked heating
before an HA restart keeps blocking if it is still open.

## Tuning guide

1. Start with all offsets at 0 and a wide range (min 5, max 30) on every sensor.
2. After a day, open the room card. **Suggested offset** is how much warmer (+) or colder (−)
   each secondary sensor typically reads than the reference sensor, minus 0.3 °C, so it is
   satisfied just before the reference sensor. Press **Apply**; you can still set any offset
   by hand. The TRV usually ends up at around −1.5 to −3.5 °C. Until its offset is applied,
   the TRV reading (offset 0) keeps the heating running longer than needed.
3. Set **min/max** as limits, e.g. reference sensor min 18 / max 23. The reference
   sensor's heating request overrides an additional sensor's maximum.
4. If rooms heat up too slowly, raise **gain** (Tuning section). If they overshoot, lower it
   or raise **hysteresis**.
5. Use HA automations or a scheduler card to change the room climate target over the day.
   Do not schedule the TRV itself.

## Entities per room

| Entity | Purpose |
|---|---|
| `select.<room>_mode` | Room mode: `heat` / `vacation` / `off` / `disabled` |
| `climate.<room>` | Room target, Heat/Off, preset `away` (vacation). Attributes: reason, per-sensor status |
| `number.<room>_<sensor>_offset/_min/_max` | Per-sensor settings (offset carries suggestion attributes) |
| `number.<room>_gain/_hysteresis/_vacation_temperature` | Tuning |
| `switch.<room>_automation` | Kill switch |
| `switch.<room>_trv_lock` | Keep the TRV child lock engaged (only if a lock entity is configured) |
| `binary_sensor.<room>_heating` / `_window_blocked` | Heating demand / window blocking |
| `sensor.<room>_control_reason`, `_heat_deficit`, `_requested_trv_setpoint`, `_<sensor>_effective_target` | Diagnostics and chart history |

## Development

```bash
python3.14 -m venv .venv && .venv/bin/pip install -r requirements_dev.txt
.venv/bin/ruff check . && .venv/bin/pytest

npm ci
npm run typecheck && npm run build   # writes custom_components/multisensor_heating/frontend/
```

The built JS bundle is committed so that HACS and manual installs work without Node.
