import { LitElement, css, html, nothing } from "lit";
import {
  MODES,
  RETRY_MS,
  STATUS,
  roomMode,
  setRoomMode,
  fireEvent,
  fmt,
  getRooms,
  navigate,
  num,
  openWindows,
  roomReason,
  slug,
} from "./api";
import type { RoomCard } from "./room-card";
import type { HomeAssistant, RoomInfo } from "./types";

export interface OverviewConfig {
  type: string;
  title?: string;
  rooms?: string[];
  tap_action?: "details" | "more-info" | "navigate" | "none";
  show_vacation_toggle?: boolean;
}

export class OverviewCard extends LitElement {
  static properties = {
    hass: { attribute: false },
    _config: { state: true },
    _rooms: { state: true },
    _error: { state: true },
    _detail: { state: true },
  };

  declare hass: HomeAssistant;
  declare _config: OverviewConfig;
  declare _rooms?: RoomInfo[];
  declare _error?: string;
  /** Room card shown in place of the tiles (tap_action: details). */
  declare _detail?: RoomCard;
  private _loading = false;

  static getConfigElement(): HTMLElement {
    return document.createElement("multisensor-heating-overview-card-editor");
  }

  static getStubConfig(): Partial<OverviewConfig> {
    return { title: "Heating", tap_action: "details" };
  }

  setConfig(config: OverviewConfig): void {
    this._config = { tap_action: "more-info", ...config };
    this._detail = undefined;
  }

  /** Sections view: use the full section width. */
  getGridOptions(): Record<string, unknown> {
    return { columns: "full", min_columns: 6 };
  }

  getCardSize(): number {
    if (this._detail) return this._detail.getCardSize();
    return 1 + Math.ceil((this._rooms?.length ?? 2) / 2) * 2;
  }

  protected willUpdate(): void {
    if (this._detail) this._detail.hass = this.hass;
  }

  protected updated(): void {
    if (this.hass && !this._rooms && !this._loading) void this._load();
  }

  private async _load(): Promise<void> {
    this._loading = true;
    try {
      const rooms = await getRooms(this.hass, true);
      const filter = this._config.rooms;
      this._rooms = filter?.length
        ? rooms.filter((r) => filter.includes(r.entry_id) || filter.includes(r.name))
        : rooms;
      this._error = undefined;
    } catch (err) {
      this._error = `Multi-Sensor Heating not available: ${(err as Error).message ?? err}`;
      window.setTimeout(() => void this._load(), RETRY_MS);
    } finally {
      this._loading = false;
    }
  }

  protected render() {
    if (!this._config || !this.hass) return nothing;
    if (this._detail) return html`${this._detail}`;
    const showVacation = this._config.show_vacation_toggle !== false && !!this._rooms?.length;
    return html`
      <ha-card>
        ${this._config.title || showVacation
          ? html`<div class="header">
              <span class="title">${this._config.title ?? ""}</span>
              ${showVacation ? this._vacationToggle() : nothing}
            </div>`
          : nothing}
        <div class="grid">
          ${this._error
            ? html`<div class="msg">${this._error}</div>`
            : !this._rooms
              ? html`<div class="msg">Loading…</div>`
              : this._rooms.length === 0
                ? html`<div class="msg">No rooms configured yet. Add one in Settings → Devices & services.</div>`
                : this._rooms.map((room) => this._tile(room))}
        </div>
      </ha-card>
    `;
  }

  /** Rooms the global vacation button acts on: Off and Disabled rooms are left alone. */
  private _vacationRooms(): RoomInfo[] {
    return (this._rooms ?? []).filter((r) => ["heat", "vacation"].includes(roomMode(this.hass, r) ?? ""));
  }

  private _vacationToggle() {
    const rooms = this._vacationRooms();
    const away = rooms.filter((r) => roomMode(this.hass, r) === "vacation").length;
    const all = rooms.length > 0 && away === rooms.length;
    const label = all ? "Vacation: all rooms" : away ? `Vacation: ${away}/${rooms.length} rooms` : "Vacation";
    return html`<button
      class="vacation ${all ? "on" : away ? "partial" : ""}"
      title=${all ? "Turn vacation off in all rooms" : "Turn vacation on in all heated rooms"}
      ?disabled=${!rooms.length}
      @click=${() => this._setVacation(!all)}
    >
      <ha-icon icon="mdi:beach"></ha-icon>${label}
    </button>`;
  }

  private _setVacation(on: boolean): void {
    const rooms = this._vacationRooms().filter((r) => roomMode(this.hass, r) === (on ? "heat" : "vacation"));
    const question = on
      ? `Turn on vacation mode in ${rooms.length} room(s)? TRVs will hold the vacation temperature. Rooms that are Off or Disabled are not changed.`
      : `Turn off vacation mode in ${rooms.length} room(s) and resume heating?`;
    if (!rooms.length || !window.confirm(question)) return;
    rooms.forEach((r) => setRoomMode(this.hass, r, on ? "vacation" : "heat"));
  }

  private _modeSelector(room: RoomInfo) {
    const mode = roomMode(this.hass, room);
    return html`<div class="modes" role="radiogroup" aria-label="Room mode" @click=${(e: Event) => e.stopPropagation()}>
      ${MODES.map(
        (m) => html`<button
          role="radio"
          aria-checked=${mode === m.value}
          aria-label=${m.label}
          class="mode ${mode === m.value ? "active" : ""}"
          style="--mode-color:${m.color}"
          title="${m.label}: ${m.title}"
          @click=${() => mode !== m.value && setRoomMode(this.hass, room, m.value)}
        >
          <ha-icon .icon=${m.icon}></ha-icon>
        </button>`,
      )}
    </div>`;
  }

  private _tile(room: RoomInfo) {
    const hass = this.hass;
    const climateId = room.entities.climate;
    const status = STATUS[roomReason(hass, room)] ?? STATUS.unknown;
    const current = num(hass, climateId, "current_temperature");
    const target = num(hass, climateId, "temperature");
    const trvTemp = num(hass, room.trv_entity, "current_temperature");
    const trvSet = num(hass, room.trv_entity, "temperature");
    const windows = openWindows(hass, room);
    const locked = room.lock_entity && hass.states[room.lock_entity]?.state === "locked";
    const delta = current != null && target != null ? current - target : undefined;

    return html`
      <div class="tile" style="--status-color:${status.color}" @click=${() => this._tap(room)}>
        <div class="top">
          <span class="name">${room.name}</span>
          <span class="chip"><ha-icon .icon=${status.icon}></ha-icon>${status.label}</span>
        </div>
        <div class="temps">
          <span class="current">${fmt(current)}<span class="unit">°C</span></span>
          ${delta != null
            ? html`<span class="delta ${delta < 0 ? "cold" : "warm"}">${delta > 0 ? "+" : ""}${delta.toFixed(1)}</span>`
            : nothing}
        </div>
        <div class="target-row" @click=${(e: Event) => e.stopPropagation()}>
          <button class="step" aria-label="Lower target" @click=${() => this._step(climateId, target, -0.5)}>
            <ha-icon icon="mdi:minus"></ha-icon>
          </button>
          <span class="target">Target <b>${fmt(target)}°</b></span>
          <button class="step" aria-label="Raise target" @click=${() => this._step(climateId, target, 0.5)}>
            <ha-icon icon="mdi:plus"></ha-icon>
          </button>
        </div>
        ${this._modeSelector(room)}
        <div class="foot">
          <span title="TRV temperature → TRV setpoint"><ha-icon icon="mdi:radiator"></ha-icon>
            ${fmt(trvTemp)}° → ${fmt(trvSet)}°</span>
          <span class="icons">
            ${windows.length ? html`<ha-icon class="warn" icon="mdi:window-open-variant" title="Window open"></ha-icon>` : nothing}
            ${locked ? html`<ha-icon icon="mdi:lock" title="TRV locked"></ha-icon>` : nothing}
          </span>
        </div>
      </div>
    `;
  }

  private _step(climateId: string | null, target: number | undefined, delta: number): void {
    if (!climateId || target == null) return;
    void this.hass.callService("climate", "set_temperature", {
      entity_id: climateId,
      temperature: Math.min(30, Math.max(5, target + delta)),
    });
  }

  private _openDetail(room: RoomInfo): void {
    const card = document.createElement("multisensor-heating-room-card") as RoomCard;
    card.setConfig({ type: "custom:multisensor-heating-room-card", entry_id: room.entry_id });
    card.onBack = () => (this._detail = undefined);
    this._detail = card;
  }

  private _tap(room: RoomInfo): void {
    if (this._config.tap_action === "details") {
      this._openDetail(room);
    } else if (this._config.tap_action === "navigate") {
      const base = window.location.pathname.split("/").filter(Boolean)[0] ?? "lovelace";
      navigate(`/${base}/${slug(room.name)}`);
    } else if (this._config.tap_action !== "none" && room.entities.climate) {
      fireEvent(this, "hass-more-info", { entityId: room.entities.climate });
    }
  }

  static styles = css`
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      padding: 16px 16px 0;
    }
    .title {
      font-size: 24px;
      font-weight: 400;
    }
    .vacation {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      border: 1px solid var(--divider-color, #e0e0e0);
      border-radius: 18px;
      padding: 6px 12px 6px 8px;
      background: none;
      color: var(--primary-text-color);
      font: inherit;
      font-size: 0.9em;
      cursor: pointer;
      --mdc-icon-size: 18px;
    }
    .vacation[disabled] {
      opacity: 0.5;
      cursor: default;
    }
    .modes {
      display: flex;
      border: 1px solid var(--divider-color, #e0e0e0);
      border-radius: 10px;
      overflow: hidden;
      cursor: default;
    }
    .mode {
      flex: 1;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: none;
      border-right: 1px solid var(--divider-color, #e0e0e0);
      padding: 4px 0;
      background: none;
      color: var(--secondary-text-color);
      cursor: pointer;
      --mdc-icon-size: 18px;
    }
    .mode:last-child {
      border-right: none;
    }
    .mode.active {
      color: var(--mode-color);
      background: color-mix(in srgb, var(--mode-color) 16%, transparent);
    }
    .vacation.on,
    .vacation.partial {
      border-color: #8e44ad;
      color: #8e44ad;
    }
    .vacation.on {
      background: color-mix(in srgb, #8e44ad 12%, transparent);
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
      gap: 12px;
      padding: 12px 16px 16px;
    }
    ha-card:not([header]) .grid,
    ha-card .grid:first-child {
      padding-top: 16px;
    }
    .msg {
      color: var(--secondary-text-color);
      padding: 8px 0;
    }
    .tile {
      position: relative;
      cursor: pointer;
      border-radius: 12px;
      padding: 12px 14px;
      background: color-mix(in srgb, var(--status-color) 8%, var(--card-background-color, #fff));
      border: 1px solid color-mix(in srgb, var(--status-color) 35%, transparent);
      display: flex;
      flex-direction: column;
      gap: 6px;
      transition: transform 0.1s ease;
    }
    .tile:hover {
      transform: translateY(-1px);
    }
    .top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }
    .name {
      font-weight: 600;
      font-size: 1.05em;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 0.75em;
      font-weight: 600;
      padding: 2px 8px 2px 6px;
      border-radius: 10px;
      color: var(--status-color);
      background: color-mix(in srgb, var(--status-color) 15%, transparent);
      white-space: nowrap;
      --mdc-icon-size: 14px;
    }
    .temps {
      display: flex;
      align-items: baseline;
      gap: 8px;
    }
    .current {
      font-size: 2.2em;
      font-weight: 300;
      line-height: 1.1;
    }
    .unit {
      font-size: 0.45em;
      color: var(--secondary-text-color);
      margin-left: 2px;
    }
    .delta {
      font-size: 0.85em;
      font-weight: 600;
    }
    .delta.cold {
      color: var(--info-color, #039be5);
    }
    .delta.warm {
      color: var(--state-climate-heat-color, #ff8100);
    }
    .target-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      cursor: default;
    }
    .step {
      border: none;
      border-radius: 50%;
      width: 30px;
      height: 30px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      color: var(--primary-text-color);
      background: color-mix(in srgb, var(--primary-text-color) 8%, transparent);
      --mdc-icon-size: 18px;
    }
    .step:hover {
      background: color-mix(in srgb, var(--primary-text-color) 16%, transparent);
    }
    .target {
      color: var(--secondary-text-color);
    }
    .target b {
      color: var(--primary-text-color);
      font-size: 1.1em;
    }
    .foot {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 0.85em;
      color: var(--secondary-text-color);
      --mdc-icon-size: 16px;
    }
    .icons {
      display: inline-flex;
      gap: 4px;
    }
    .warn {
      color: var(--info-color, #039be5);
    }
  `;
}
