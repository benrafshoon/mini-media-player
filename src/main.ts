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

const TRANSITION_FALLBACK_MS = 350;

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
  private _ro?: ResizeObserver;
  private _timers: Record<string, ReturnType<typeof setTimeout>> = {};
  private _overflowRaf?: number;
  private _artworkKey?: string;
  private _lastObservedWidth?: number;
  private _activePlayer?: MediaPlayerObject;
  private _lastActiveBgHeight?: number;
  private _progressAccentColor = '';
  private _lastMediaInfo: { text: string; prefix: string; attr: string }[] = [];
  private prevBackgroundColor = '';
  private _prevArtworkSeq = 0;
  private _wasHasArtwork = false;
  @state() private _fadeArtwork = false;
  @state() private _frozenArtworkHeight?: number;
  @state() private _progressPlayer?: MediaPlayerObject;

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
    if (!this.player) return;
    if (changedProps.has('player') || changedProps.has('config') || changedProps.has('idle')) {
      if (this.player.isActive) {
        this._activePlayer = this.player;
      }
      const items = this.player.mediaInfo;
      if (items.length > 0) this._lastMediaInfo = items;
      this.syncProgress();
      this.syncArtwork();
    }
    if (this.showProgress) {
      this._progressAccentColor = this.effectiveForegroundColor;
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
    Object.keys(this._timers).forEach((key) => this.cancelTimer(key));
    if (this._overflowRaf !== undefined) {
      window.cancelAnimationFrame(this._overflowRaf);
      this._overflowRaf = undefined;
    }
  }

  private scheduleTimer(key: string, fn: () => void, ms: number): void {
    this.cancelTimer(key);
    this._timers[key] = setTimeout(() => {
      delete this._timers[key];
      fn();
    }, ms);
  }

  private cancelTimer(key: string): void {
    if (this._timers[key]) {
      clearTimeout(this._timers[key]);
      delete this._timers[key];
    }
  }

  private connectResizeObserver(): void {
    this._ro = new ResizeObserver((entries: ResizeObserverEntry[]) => {
      entries.forEach((entry) => {
        const width = entry.contentRect.width;
        if (this._lastObservedWidth === width) return;
        this._lastObservedWidth = width;
        window.requestAnimationFrame(() => {
          if (this.config.info === 'scroll') this.computeOverflow();
          if (!this._timers.resize) {
            this.computeRect(entry);
            this.scheduleTimer(
              'resize',
              () => {
                if (this._resizeEntry) {
                  this.computeRect(this._resizeEntry);
                }
              },
              250,
            );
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

    this.scheduleTimer(
      'initial',
      () => {
        this.initial = false;
      },
      250,
    );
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
        <div class="mmp-player" @transitionend=${this.handlePlayerTransitionEnd}>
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
            ${!config.collapse
        ? html`
                  <div class=${classMap({ 'mmp-player__controls': true, '--collapsed': !this.player.isActive })}>
                    <div class="mmp-player__controls__inner" ?inert=${!this.player.isActive}>
                      <mmp-media-controls
                        .player=${this._activePlayer || this.player}
                        .config=${config}
                        .break=${this.break}
                      >
                      </mmp-media-controls>
                    </div>
                  </div>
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
        <div
          class=${classMap({
            mmp__container: true,
            '--hidden': !this.showProgress,
          })}
          style=${styleMap(
            !this.showProgress && this._progressAccentColor ? { '--mmp-accent-color': this._progressAccentColor } : {},
          )}
          @transitionend=${this.handleProgressTransitionEnd}
        >
          ${this._progressPlayer
        ? html`
                <mmp-progress
                  .player=${this._progressPlayer}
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
    this.cancelTimer('fadeArtwork');
    if (this._fadeArtwork) this._fadeArtwork = false;
  }

  private setFadeArtwork(fadeIn: boolean): void {
    this.clearFadeArtwork();
    if (!fadeIn) return;
    this._fadeArtwork = true;
    this.scheduleTimer('fadeArtwork', () => this.clearFadeArtwork(), TRANSITION_FALLBACK_MS);
  }

  private clearPrevThumbnail(seq?: number): void {
    if (seq !== undefined && seq !== this._prevArtworkSeq) return;
    this.cancelTimer('prevThumbnail');
    if (this.prevThumbnail) {
      this.prevThumbnail = '';
      this.prevBackgroundColor = '';
    }
  }

  private schedulePrevThumbnailClear(): void {
    const delay = this.config.artwork === 'material' ? 1100 : 600;
    const seq = this._prevArtworkSeq;
    this.scheduleTimer('prevThumbnail', () => this.clearPrevThumbnail(seq), delay);
  }

  private unfreezeArtwork(): void {
    this.cancelTimer('unfreezeArtwork');
    if (this._frozenArtworkHeight && this.player?.hasArtwork) {
      this._frozenArtworkHeight = undefined;
    }
  }

  private handlePlayerTransitionEnd(e: TransitionEvent): void {
    if (e.target !== e.currentTarget || !e.propertyName.startsWith('padding')) return;
    this.unfreezeArtwork();
  }

  private clearArtworkNow(preserveFrozen = false): void {
    this.cancelTimer('clearArtwork');
    this.thumbnail = '';
    this.backgroundColor = '';
    if (!preserveFrozen) {
      this.cancelTimer('unfreezeArtwork');
      this._frozenArtworkHeight = undefined;
    }
  }

  private scheduleClearArtwork(): void {
    this.scheduleTimer(
      'clearArtwork',
      () => {
        if (!this.player?.hasArtwork) this.clearArtworkNow();
      },
      TRANSITION_FALLBACK_MS,
    );
  }

  private handleArtworkTransitionEnd(e: TransitionEvent): void {
    if (e.target !== e.currentTarget || e.propertyName !== 'opacity') return;
    if (!this.player?.hasArtwork && this._timers.clearArtwork) {
      this.clearArtworkNow();
    }
  }

  private get showProgress(): boolean {
    return Boolean(this.player?.isActive && this.player?.hasProgress);
  }

  private clearProgress(): void {
    this.cancelTimer('clearProgress');
    if (!this.showProgress) {
      this._progressPlayer = undefined;
      this._progressAccentColor = '';
    }
  }

  private syncProgress(): void {
    this.cancelTimer('clearProgress');
    if (this.showProgress) {
      this._progressPlayer = this.player;
    } else if (this._progressPlayer) {
      if (this.initial) this.clearProgress();
      else this.scheduleTimer('clearProgress', () => this.clearProgress(), TRANSITION_FALLBACK_MS);
    }
  }

  private handleProgressTransitionEnd(e: TransitionEvent): void {
    if (e.target !== e.currentTarget || e.propertyName !== 'opacity') return;
    if (this._timers.clearProgress) this.clearProgress();
  }

  renderArtworkLayer(): TemplateResult | undefined {
    if (!this.thumbnail || this.config.artwork === 'default') return;
    const prevSeq = this._prevArtworkSeq;
    const frozenStyle = this._frozenArtworkHeight
      ? {
          height: `${this._frozenArtworkHeight}px`,
          bottom: 'auto',
          '--mmp-artwork-size': `${this._frozenArtworkHeight}px`,
        }
      : {};

    return html`<div
      class=${classMap({ mmp__artwork: true, '--fade-in': this._fadeArtwork })}
      style=${styleMap(frozenStyle)}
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

    return html`<div class=${classMap({ 'entity__info__media-wrap': true, '--collapsed': items.length === 0 })}>
      <div
        class="entity__info__media"
        ?short=${this.config.info === 'short' || !this.player.isActive}
        ?short-scroll=${this.config.info === 'scroll'}
        ?scroll=${this.overflow}
        style="animation-duration: ${this.overflow}s;"
      >
        ${this.config.info === 'scroll'
          ? html` <div>
              <div class="marquee">
                ${this._lastMediaInfo.map((i) => html`<span class=${`attr__${i.attr}`}>${i.prefix + i.text}</span>`)}
              </div>
            </div>`
          : ''}
        ${this._lastMediaInfo.map((i) => html`<span class=${`attr__${i.attr}`}>${i.prefix + i.text}</span>`)}
      </div>
    </div>`;
  }

  speakerCount(): string | undefined {
    if (this.config.speaker_group.show_group_count) {
      const count = this.groupMgmtPlayer ? this.groupMgmtPlayer.groupCount : this.player.groupCount;
      return count > 1 ? ` +${count - 1}` : '';
    }
    return;
  }

  private get effectiveForegroundColor(): string {
    return (
      this.foregroundColor ||
      (this.config.artwork === 'material' && this.player.hasArtwork && this.thumbnail ? 'var(--mmp-base-color)' : '')
    );
  }

  computeStyles(): DirectiveResult<typeof StyleMapDirective> {
    const { scale } = this.config;
    const foreground = this.effectiveForegroundColor;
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

    if (wasHasArtwork && !hasArtwork && this.config.artwork === 'material') {
      this.cancelTimer('unfreezeArtwork');
      const bgHeight = this.shadowRoot?.querySelector('.mmp__bg')?.getBoundingClientRect().height || undefined;
      this._frozenArtworkHeight = bgHeight;
      if (bgHeight) this._lastActiveBgHeight = bgHeight;
    } else if (!wasHasArtwork && hasArtwork && this.config.artwork === 'material' && !this.initial) {
      const targetHeight = this._lastActiveBgHeight || this.estimateExpandedHeight();
      if (targetHeight) {
        this._frozenArtworkHeight = targetHeight;
        this.scheduleTimer('unfreezeArtwork', () => this.unfreezeArtwork(), TRANSITION_FALLBACK_MS);
      }
    } else if ((hasArtwork && !this._timers.unfreezeArtwork) || this.config.artwork !== 'material') {
      this.cancelTimer('unfreezeArtwork');
      this._frozenArtworkHeight = undefined;
    }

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
      this.clearArtworkNow(true);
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
    this.cancelTimer('clearArtwork');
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

    const diff = (Date.now() - new Date(this.player.updatedAt).getTime()) / 1000;
    this.scheduleTimer(
      'idle',
      () => {
        this.idle = this.player.checkIdleAfter(delay);
        this.player.idle = this.idle;
      },
      (delay * 60 - diff) * 1000,
    );
  }

  public getCardSize(): number {
    return this.config.collapse ? 1 : 2;
  }

  private estimateExpandedHeight(): number | undefined {
    const coreH = this.shadowRoot?.querySelector('.mmp-player__core')?.getBoundingClientRect().height || 0;
    if (!coreH) return undefined;
    const adds = this.shadowRoot?.querySelector('.mmp-player__adds');
    let addsH = 0;
    if (adds) {
      Array.from(adds.children).forEach((child) => {
        const el = child as HTMLElement;
        if (el.classList.contains('mmp-player__controls')) {
          addsH += (el.querySelector('mmp-media-controls') as HTMLElement | null)?.offsetHeight || 0;
        } else {
          addsH += el.offsetHeight;
        }
      });
    }
    const hasRuntime = !this.config.hide.runtime && this.player.hasProgress;
    let bottomPad = 16;
    if (hasRuntime) bottomPad = this.config.group ? 28 : 32;
    else if (this.player.hasProgress && this.config.group) bottomPad = 10;
    return coreH + addsH + 16 + bottomPad;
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
