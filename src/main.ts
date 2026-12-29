// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// // @ts-nocheck
import {
  LitElement,
  html,
  CSSResultGroup,
  PropertyValues,
  TemplateResult,
} from 'lit';
import { property, state, customElement } from 'lit/decorators.js';
import { classMap } from 'lit/directives/class-map';
import { styleMap } from 'lit/directives/style-map';
import { keyed } from 'lit/directives/keyed';
import type { DirectiveResult } from 'lit/directive.js';
import type { StyleMapDirective } from 'lit/directives/style-map.js';

import ResizeObserver from 'resize-observer-polyfill';

import { generateConfig } from './config/config';
import MediaPlayerObject from './model';
import { computeEntityName, entityNamesChanged } from './entity-name';
import style from './style';
import sharedStyle from './sharedStyle';
import handleClick from './utils/handleClick';
import { getCachedArtwork, fetchAndCacheArtwork, extractAndCacheColors } from './utils/artworkCache';

import './ensureComponents';

import './components/groupList';
import './components/dropdown';
import './components/shortcuts';
import './components/tts';
import './components/progress';
import './components/powerstrip';
import './components/mediaControls';

import { UPDATE_PROPS, BREAKPOINT } from './const';
import { HomeAssistant, MediaPlayerEntity, MediaPlayerEntityState } from './types';
import { MiniMediaPlayerBaseConfiguration, MiniMediaPlayerConfiguration } from './config/types';

@customElement('mini-media-player')
// eslint-disable-next-line @typescript-eslint/no-unused-vars
class MiniMediaPlayer extends LitElement {
  @property({ attribute: false })
  set hass(hass) {
    if (!hass) return;
    const entity = hass.states[this.config.entity] as MediaPlayerEntity;
    const oldHass = this._hass;
    this._hass = hass;
    // The name resolves against the entity/device/area/floor registries, and HA
    // swaps the real formatEntityName in asynchronously once translations load.
    // Neither changes an entity state, so nothing below would re-render it.
    if (entityNamesChanged(oldHass, hass)) this.requestUpdate();
    if (entity && this.entity !== entity) {
      this.entity = entity;
      this.player = new MediaPlayerObject(hass, this.config, entity);
      this.rtl = this.computeRTL(hass);
      this.idle = this.player.idle;
      if (this.player.trackIdle) this.updateIdleStatus();
    }
    if (this.config && this.config.speaker_group && this.config.speaker_group.group_mgmt_entity) {
      const altPlayer = hass.states[this.config.speaker_group.group_mgmt_entity] as MediaPlayerEntity;
      if (altPlayer && this.groupMgmtEntity !== altPlayer) {
        this.groupMgmtEntity = altPlayer;
        this.groupMgmtPlayer = new MediaPlayerObject(hass, this.config, altPlayer);
      }
    }
  }

  get hass(): HomeAssistant {
    return this._hass;
  }

  @state() private _overflow?: number;
  @state() private initial = true;
  @state() private thumbnail = '';
  @state() private prevThumbnail = '';
  @state() private edit = false;
  @state() private rtl = false;
  @state() private foregroundColor = '';
  @state() private backgroundColor = '';

  @state() private config!: MiniMediaPlayerConfiguration;
  @state() private _hass!: HomeAssistant;
  @state() private entity?: MediaPlayerEntity;
  @state() private player!: MediaPlayerObject;
  @state() private idle!: boolean;
  @state() private groupMgmtPlayer?: MediaPlayerObject;
  @state() private groupMgmtEntity?: MediaPlayerEntity;
  @state() private break = false;
  @state() private _resizeEntry?: ResizeObserverEntry;
  @state() private _resizeTimer?: NodeJS.Timeout;
  @state() private _idleTracker?: NodeJS.Timeout;
  private _ro?: ResizeObserver;
  private _initialTimer?: NodeJS.Timeout;
  private _fadeArtworkTimer?: NodeJS.Timeout;
  private _prevThumbnailTimer?: NodeJS.Timeout;
  private _clearArtworkTimer?: NodeJS.Timeout;
  private _overflowRaf?: number;
  private _artworkKey?: string;
  private prevBackgroundColor = '';
  private _prevArtworkSeq = 0;
  private _wasHasArtwork = false;
  @state() private _fadeArtwork = false;

  public static async getConfigElement() {
    await import('./editor');
    return document.createElement('mini-media-player-editor');
  }

  static get styles(): CSSResultGroup {
    return [sharedStyle, style];
  }

  set overflow(value: number | undefined) {
    if (this._overflow !== value) this._overflow = value;
  }

  get overflow(): number | undefined {
    return this._overflow;
  }

  get name(): string {
    return computeEntityName(this._hass, this.entity, this.config.name);
  }

  setConfig(config: MiniMediaPlayerBaseConfiguration) {
    this.config = generateConfig(config);
  }

  protected shouldUpdate(changedProps: PropertyValues): boolean {
    if (this.break === undefined) this.computeRect(this);
    return UPDATE_PROPS.some((prop) => changedProps.has(prop)) && Boolean(this.player);
  }

  protected willUpdate(changedProps: PropertyValues): void {
    if (this.player && (changedProps.has('player') || changedProps.has('config'))) {
      this.syncArtwork();
    }
  }

  connectedCallback(): void {
    super.connectedCallback();
    if (this.hasUpdated && !this._ro) {
      this.connectResizeObserver();
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this._ro) {
      this._ro.disconnect();
      this._ro = undefined;
    }
    [
      this._resizeTimer,
      this._initialTimer,
      this._fadeArtworkTimer,
      this._prevThumbnailTimer,
      this._clearArtworkTimer,
      this._idleTracker,
    ].forEach((timer) => {
      if (timer) clearTimeout(timer);
    });
    if (this._overflowRaf !== undefined) {
      window.cancelAnimationFrame(this._overflowRaf);
      this._overflowRaf = undefined;
    }
    this._resizeTimer = undefined;
    this._initialTimer = undefined;
    this._fadeArtworkTimer = undefined;
    this._prevThumbnailTimer = undefined;
    this._clearArtworkTimer = undefined;
    this._idleTracker = undefined;
  }

  private connectResizeObserver(): void {
    this._ro = new ResizeObserver((entries: ResizeObserverEntry[]) => {
      entries.forEach((entry) => {
        window.requestAnimationFrame(() => {
          if (this.config.info === 'scroll') this.computeOverflow();
          if (!this._resizeTimer) {
            this.computeRect(entry);
            this._resizeTimer = setTimeout(() => {
              this._resizeTimer = undefined;
              if (this._resizeEntry) {
                this.computeRect(this._resizeEntry);
              }
            }, 250);
          }
          this._resizeEntry = entry;
        });
      });
    });
    this._ro.observe(this);
  }

  protected firstUpdated() {
    this.computeRect(this);
    this.connectResizeObserver();

    this._initialTimer = setTimeout(() => {
      this.initial = false;
      this._initialTimer = undefined;
    }, 250);
    this.edit = this.config.speaker_group.expanded || false;
  }

  protected updated() {
    if (this.config.info === 'scroll') {
      this.computeOverflow();
      if (this._overflowRaf !== undefined) window.cancelAnimationFrame(this._overflowRaf);
      this._overflowRaf = window.requestAnimationFrame(() => {
        this._overflowRaf = undefined;
        this.computeOverflow();
      });
    }
  }

  render({ config } = this): TemplateResult | void {
    return html`
      <ha-card
        class=${this.computeClasses()}
        style=${this.computeStyles()}
        @click=${(e) => this.handlePopup(e)}
        artwork=${config.artwork}
        content=${this.player.content}
      >
        <div class="mmp__bg">${this.renderBackground()} ${this.renderArtworkLayer()}</div>
        <div class="mmp-player">
          <div class="mmp-player__core flex" ?inactive=${this.player.idle}>
            ${this.renderIcon()}
            <div class="entity__info">${this.renderEntityName()} ${this.renderMediaInfo()}</div>
            <mmp-powerstrip
              @toggleGroupList=${this.toggleGroupList}
              .hass=${this.hass}
              .player=${this.player}
              .config=${config}
              .groupVisible=${this.edit}
              .idle=${this.idle}
              ?flow=${config.flow}
            >
            </mmp-powerstrip>
          </div>
          <div class="mmp-player__adds">
            ${!config.collapse && this.player.isActive
        ? html`
                  <mmp-media-controls .player=${this.player} .config=${config} .break=${this.break}>
                  </mmp-media-controls>
                `
        : ''}
            <mmp-shortcuts .player=${this.player} .shortcuts=${config.shortcuts}> </mmp-shortcuts>
            ${config.tts
        ? html` <mmp-tts .config=${config.tts} .hass=${this.hass} .player=${this.player}> </mmp-tts> `
        : ''}
            <mmp-group-list
              .hass=${this.hass}
              .visible=${this.edit}
              .entities=${config.speaker_group.entities}
              .player=${this.groupMgmtPlayer ? this.groupMgmtPlayer : this.player}
              >>
            </mmp-group-list>
          </div>
        </div>
        <div class="mmp__container">
          ${this.player.isActive && this.player.hasProgress
        ? html`
                <mmp-progress
                  .player=${this.player}
                  .showTime=${!this.config.hide.runtime}
                  .showRemainingTime=${!this.config.hide.runtime_remaining}
                >
                </mmp-progress>
              `
        : ''}
        </div>
      </ha-card>
    `;
  }

  computeClasses({ config } = this) {
    return classMap({
      '--responsive': this.break || config.hide.icon,
      '--initial': this.initial,
      '--bg': config.background || false,
      '--group': config.group,
      '--more-info': config.tap_action.action !== 'none',
      '--has-artwork': this.player.hasArtwork && this.thumbnail,
      '--flow': config.flow,
      '--collapse': config.collapse,
      '--rtl': this.rtl,
      '--progress': this.player.hasProgress,
      '--runtime': !config.hide.runtime && this.player.hasProgress,
      '--inactive': !this.player.isActive,
    });
  }

  private clearFadeArtwork(e?: Event): void {
    if (e && e.target !== e.currentTarget) return;
    if (this._fadeArtworkTimer) {
      clearTimeout(this._fadeArtworkTimer);
      this._fadeArtworkTimer = undefined;
    }
    if (this._fadeArtwork) this._fadeArtwork = false;
  }

  private setFadeArtwork(fadeIn: boolean): void {
    this.clearFadeArtwork();
    if (!fadeIn) return;
    this._fadeArtwork = true;
    const delay = this.config.artwork === 'default' ? 350 : 600;
    this._fadeArtworkTimer = setTimeout(() => {
      this.clearFadeArtwork();
    }, delay);
  }

  private clearPrevThumbnail(seq?: number): void {
    if (seq !== undefined && seq !== this._prevArtworkSeq) return;
    if (this._prevThumbnailTimer) {
      clearTimeout(this._prevThumbnailTimer);
      this._prevThumbnailTimer = undefined;
    }
    if (this.prevThumbnail) {
      this.prevThumbnail = '';
      this.prevBackgroundColor = '';
    }
  }

  private schedulePrevThumbnailClear(): void {
    if (this._prevThumbnailTimer) clearTimeout(this._prevThumbnailTimer);
    const delay = this.config.artwork === 'material' ? 1100 : 600;
    const seq = this._prevArtworkSeq;
    this._prevThumbnailTimer = setTimeout(() => {
      this.clearPrevThumbnail(seq);
    }, delay);
  }

  private cancelClearArtwork(): void {
    if (this._clearArtworkTimer) {
      clearTimeout(this._clearArtworkTimer);
      this._clearArtworkTimer = undefined;
    }
  }

  private clearArtworkNow(): void {
    this.cancelClearArtwork();
    this.thumbnail = '';
    this.backgroundColor = '';
  }

  private scheduleClearArtwork(): void {
    this.cancelClearArtwork();
    this._clearArtworkTimer = setTimeout(() => {
      this._clearArtworkTimer = undefined;
      if (!this.player?.hasArtwork) this.clearArtworkNow();
    }, 600);
  }

  private handleArtworkTransitionEnd(e: TransitionEvent): void {
    if (e.target !== e.currentTarget || e.propertyName !== 'opacity') return;
    if (!this.player?.hasArtwork && this._clearArtworkTimer) {
      this.clearArtworkNow();
    }
  }

  renderArtworkLayer(): TemplateResult | undefined {
    if (!this.thumbnail || this.config.artwork === 'default') return;
    const prevSeq = this._prevArtworkSeq;

    return html`<div
      class=${classMap({ mmp__artwork: true, '--fade-in': this._fadeArtwork })}
      @animationend=${this.clearFadeArtwork}
      @transitionend=${this.handleArtworkTransitionEnd}
    >
      <div class="mmp__artwork__layer">
        ${this.renderCover(this.thumbnail, this.backgroundColor)}
        ${this.renderGradient(this.backgroundColor)}
      </div>
      ${this.prevThumbnail
        ? keyed(
            prevSeq,
            html`<div
              class="mmp__artwork__layer --prev"
              @animationend=${(e: AnimationEvent) => {
                e.stopPropagation();
                this.clearPrevThumbnail(prevSeq);
              }}
            >
              ${this.renderCover(this.prevThumbnail, this.prevBackgroundColor)}
              ${this.renderGradient(this.prevBackgroundColor)}
            </div>`,
          )
        : ''}
    </div>`;
  }

  renderCover(thumbnail: string, backgroundColor: string): TemplateResult {
    return html`<div
      class="cover"
      style=${styleMap({ backgroundImage: thumbnail, backgroundColor: backgroundColor || '' })}
    ></div>`;
  }

  renderGradient(backgroundColor: string): TemplateResult | undefined {
    if (this.config.artwork !== 'material') return;

    const background = backgroundColor
      || 'var(--ha-card-background, var(--card-background-color, var(--paper-card-background-color, white)))';

    return html`<div class="cover-gradient" style=${styleMap({ backgroundColor: background })}></div>`;
  }

  renderBackground(): TemplateResult | undefined {
    if (!this.config.background) return;

    return html`
      <div class="cover --bg" style=${styleMap({ backgroundImage: `url(${this.config.background})` })}></div>
    `;
  }

  handlePopup(e: MouseEvent) {
    e.stopPropagation();
    handleClick(this, this._hass, this.config, this.config.tap_action, this.player.id);
  }

  renderIcon(): TemplateResult | undefined {
    if (this.config.hide.icon) return;
    if (this.player.hasArtwork && this.thumbnail && this.config.artwork === 'default') {
      const prevSeq = this._prevArtworkSeq;
      return html` <div
        class=${classMap({ entity__artwork: true, '--fade-in': this._fadeArtwork })}
        style=${styleMap({ backgroundImage: this.thumbnail })}
        ?border=${!this.config.hide.artwork_border}
        state=${this.player.state}
        @animationend=${this.clearFadeArtwork}
      >
        ${this.prevThumbnail
          ? keyed(
              prevSeq,
              html`<div
                class="entity__artwork__prev"
                style=${styleMap({ backgroundImage: this.prevThumbnail })}
                @animationend=${(e: AnimationEvent) => {
                  e.stopPropagation();
                  this.clearPrevThumbnail(prevSeq);
                }}
              >
                ${' '}
              </div>`,
            )
          : ' '}
      </div>`;
    }

    if (this.config.icon_image != undefined) {
      return html` <div class="entity__icon">
        <img src="${this.config.icon_image}" height="100%" />
      </div>`;
    }

    const active =
      !this.config.hide.icon_state &&
      !this.player.isOff &&
      !this.player.isStandby &&
      !this.player.isUnavailable &&
      this.player.state !== MediaPlayerEntityState.UNKNOWN;
    return html` <div class="entity__icon" ?color=${active}>
      <ha-state-icon
        .hass=${this.hass}
        .icon=${this.config.icon}
        .state=${this.entity}
        .stateObj=${this.entity}
      ></ha-state-icon>
    </div>`;
  }

  renderEntityName(): TemplateResult | undefined {
    if (this.config.hide.name) return;

    return html` <div class="entity__info__name">${this.name} ${this.speakerCount()}</div>`;
  }

  renderMediaInfo(): TemplateResult | undefined {
    if (this.config.hide.info) return;
    const items = this.player.mediaInfo;

    return html` <div
      class="entity__info__media"
      ?short=${this.config.info === 'short' || !this.player.isActive}
      ?short-scroll=${this.config.info === 'scroll'}
      ?scroll=${this.overflow}
      style="animation-duration: ${this.overflow}s;"
    >
      ${this.config.info === 'scroll'
        ? html` <div>
            <div class="marquee">
              ${items.map((i) => html`<span class=${`attr__${i.attr}`}>${i.prefix + i.text}</span>`)}
            </div>
          </div>`
        : ''}
      ${items.map((i) => html`<span class=${`attr__${i.attr}`}>${i.prefix + i.text}</span>`)}
    </div>`;
  }

  speakerCount(): string | undefined {
    if (this.config.speaker_group.show_group_count) {
      const count = this.groupMgmtPlayer ? this.groupMgmtPlayer.groupCount : this.player.groupCount;
      return count > 1 ? ` +${count - 1}` : '';
    }
    return;
  }

  computeStyles(): DirectiveResult<typeof StyleMapDirective> {
    const { scale } = this.config;
    const foreground = this.foregroundColor
      || (this.config.artwork === 'material' && this.player.hasArtwork && this.thumbnail
        ? 'var(--mmp-base-color)' : '');
    return styleMap({
      ...(scale && { '--mmp-unit': `${40 * scale}px` }),
      ...(foreground &&
        this.player.isActive && {
        '--mmp-text-color': foreground,
        '--mmp-icon-color': foreground,
        '--mmp-icon-active-color': foreground,
        '--mmp-accent-color': foreground,
        '--secondary-text-color': foreground,
        '--mmp-media-cover-info-color': foreground,
        '--ha-control-color': foreground,
      }),
    });
  }

  private syncArtwork(): void {
    const { picture, hasArtwork } = this.player;
    const needsColors = this.shouldExtractColors();
    const wasHasArtwork = this._wasHasArtwork;
    this._wasHasArtwork = hasArtwork;

    if (!picture) {
      this._artworkKey = undefined;
      this.clearFadeArtwork();
      this.clearPrevThumbnail();
      this.foregroundColor = '';
      if (this.thumbnail && this.config.artwork !== 'default') {
        this.scheduleClearArtwork();
      } else {
        this.clearArtworkNow();
      }
      return;
    }

    if (!hasArtwork) {
      this._artworkKey = undefined;
      this.clearFadeArtwork();
      this.clearPrevThumbnail();
      if (!needsColors) {
        this.foregroundColor = '';
        this.backgroundColor = '';
      }
      return;
    }

    const targetKey = `${picture}|${needsColors ? 1 : 0}`;
    if (this._artworkKey === targetKey) return;
    this._artworkKey = targetKey;

    const cached = getCachedArtwork(picture);
    if (cached && (!needsColors || cached.colors)) {
      this.applyArtworkResult(
        cached.url,
        needsColors ? cached.colors : undefined,
        this.hasUpdated && !this.thumbnail,
        wasHasArtwork,
      );
      return;
    }

    if (!wasHasArtwork && this.thumbnail) {
      this.clearPrevThumbnail();
      this.clearArtworkNow();
      this.foregroundColor = '';
    }

    void (async () => {
      const entry = cached || (await fetchAndCacheArtwork(picture));
      const colors = needsColors ? await extractAndCacheColors(picture, entry) : undefined;
      if (this._artworkKey !== targetKey) return;
      this.applyArtworkResult(entry.url, colors, !this.thumbnail, wasHasArtwork);
    })();
  }

  private applyArtworkResult(
    artworkUrl: string,
    colors: [string, string] | undefined,
    fadeIn: boolean,
    canCrossfade: boolean,
  ): void {
    this.cancelClearArtwork();
    const nextThumbnail = `url(${artworkUrl})`;
    if (canCrossfade && this.thumbnail && this.thumbnail !== nextThumbnail) {
      this._prevArtworkSeq += 1;
      this.prevThumbnail = this.thumbnail;
      this.prevBackgroundColor = this.backgroundColor;
      this.schedulePrevThumbnailClear();
    }
    this.setFadeArtwork(fadeIn);
    this.thumbnail = nextThumbnail;
    [this.foregroundColor, this.backgroundColor] = colors || ['', ''];
  }

  computeOverflow(): void {
    const element = this.shadowRoot?.querySelector('.marquee') as HTMLElement | undefined;
    if (element && element.parentNode) {
      const status = element.clientWidth > (element.parentNode as HTMLElement).clientWidth;
      this.overflow = status && this.player.isActive ? 7.5 + element.clientWidth / 50 : undefined;
    }
  }

  private computeRect(entry: ResizeObserverEntry | HTMLElement) {
    if ('contentRect' in entry) {
      const { left, width } = entry.contentRect;
      this.break = width + left * 2 < BREAKPOINT;
    } else {
      const { left, width } = entry.getBoundingClientRect();
      this.break = width + left * 2 < BREAKPOINT;
    }
  }

  computeRTL(hass: HomeAssistant): boolean {
    const lang = hass.language || 'en';
    if (hass.translationMetadata.translations[lang]) {
      return hass.translationMetadata.translations[lang].isRTL || false;
    }
    return false;
  }

  toggleGroupList(): void {
    this.edit = !this.edit;
  }

  updateIdleStatus(): void {
    const delay = this.config?.idle_view?.after;
    if (!delay) {
      return;
    }

    if (this._idleTracker) clearTimeout(this._idleTracker);
    const diff = (Date.now() - new Date(this.player.updatedAt).getTime()) / 1000;
    this._idleTracker = setTimeout(() => {
      this.idle = this.player.checkIdleAfter(delay);
      this.player.idle = this.idle;
      this._idleTracker = undefined;
    }, (delay * 60 - diff) * 1000);
  }

  public getCardSize(): number {
    return this.config.collapse ? 1 : 2;
  }

  private shouldExtractColors(): boolean {
    if (this.config.artwork === 'material') return true;
    if (!this.config.adaptive_color) return false;
    return ['cover', 'full-cover', 'full-cover-fit'].includes(this.config.artwork);
  }
}

// Configures the preview in the Lovelace card picker
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(window as any).customCards = (window as any).customCards || [];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(window as any).customCards.push({
  type: 'mini-media-player',
  name: 'Mini Media Player',
  preview: false,
  description: 'A minimalistic yet customizable media player card',
  getEntitySuggestion: (hass: HomeAssistant, entityId: string) => {
    if (!hass.states[entityId]) return null;
    if (entityId.split('.')[0] !== 'media_player') return null;
    return {
      config: {
        type: 'custom:mini-media-player',
        entity: entityId,
      },
    };
  },
});
