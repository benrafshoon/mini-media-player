import { LitElement, html, css, nothing } from 'lit';

import { ICON } from '../const';
import sharedStyle from '../sharedStyle';
import './button';

class MiniMediaPlayerDropdown extends LitElement {
  static get properties() {
    return {
      items: [],
      label: String,
      selected: String,
      id: String,
      icon: Boolean,
      isOpen: Boolean,
    };
  }

  connectedCallback() {
    super.connectedCallback();
    if (this.hasHaDropdown) return;
    this._handleDocumentClick = this.handleDocumentClick.bind(this);
    document.addEventListener('click', this._handleDocumentClick);
  }

  disconnectedCallback() {
    if (this._handleDocumentClick) {
      document.removeEventListener('click', this._handleDocumentClick);
    }
    super.disconnectedCallback();
  }

  get selectedIndex() {
    return this.items.map(item => item.id).indexOf(this.selected);
  }

  get hasHaDropdown() {
    return Boolean(customElements.get('ha-dropdown') && customElements.get('ha-dropdown-item'));
  }

  renderTrigger(slotTrigger) {
    const onClick = slotTrigger ? nothing : this.toggleMenu;
    const slot = slotTrigger ? 'trigger' : nothing;
    const currentLabel = this.selected || this.label;
    if (!this.icon && currentLabel) this._lastLabel = currentLabel;
    const displayLabel = this.icon ? (this._lastLabel || currentLabel || '') : (currentLabel || '');
    return html`
      <mmp-button
        slot=${slot}
        class="mmp-dropdown__button ${this.icon ? 'icon' : ''}"
        @click=${onClick}>
        <div>
          <span class="mmp-dropdown__label-wrap" ?collapsed=${this.icon}>
            <span class="mmp-dropdown__label-clip">
              <span class='mmp-dropdown__label ellipsis'>
                ${displayLabel}
              </span>
            </span>
          </span>
          <ha-icon class='mmp-dropdown__icon' .icon=${ICON.DROPDOWN}></ha-icon>
        </div>
      </mmp-button>
    `;
  }

  render() {
    return html`
      <div
        class='mmp-dropdown'
        @click=${e => e.stopPropagation()}
        ?open=${this.isOpen}>
        ${this.hasHaDropdown ? html`
          <ha-dropdown
            placement='bottom-end'
            ?scrollable=${this.items.length > 7}
            @wa-show=${() => { this.isOpen = true; }}
            @wa-hide=${() => { this.isOpen = false; }}
            @wa-select=${this.onHaSelect}>
            ${this.renderTrigger(true)}
            ${this.items.map((item, index) => html`
              <ha-dropdown-item
                .value=${String(index)}
                ?selected=${index === this.selectedIndex}>
                ${item.icon ? html`<ha-icon slot='icon' .icon=${item.icon}></ha-icon>` : ''}
                ${item.name ? html`<span class='mmp-dropdown__item__label'>${item.name}</span>` : ''}
              </ha-dropdown-item>`)}
          </ha-dropdown>
        ` : html`
          ${this.renderTrigger(false)}
          <div class='mmp-dropdown__menu' ?open=${this.isOpen}>
            ${this.items.map((item, index) => html`
              <button
                class='mmp-dropdown__item'
                type='button'
                ?selected=${index === this.selectedIndex}
                @click=${e => this.onFallbackSelect(e, index)}>
                ${item.icon ? html`<ha-icon .icon=${item.icon}></ha-icon>` : ''}
                ${item.name ? html`<span class='mmp-dropdown__item__label'>${item.name}</span>` : ''}
              </button>`)}
          </div>
        `}
      </div>
    `;
  }

  selectIndex(index) {
    const item = this.items[index];
    if (!item || index === this.selectedIndex) return;
    this.dispatchEvent(new CustomEvent('change', {
      detail: item,
    }));
  }

  onHaSelect(e) {
    e.stopPropagation();
    this.selectIndex(Number(e.detail?.item?.value));
  }

  toggleMenu() {
    this.isOpen = !this.isOpen;
  }

  onFallbackSelect(e, index) {
    e.stopPropagation();
    this.isOpen = false;
    this.selectIndex(index);
  }

  handleDocumentClick(e) {
    if (!this.isOpen) return;
    const path = e.composedPath ? e.composedPath() : [];
    if (!path.includes(this)) this.isOpen = false;
  }

  static get styles() {
    return [
      sharedStyle,
      css`
        :host {
          display: block;
          min-width: 0;
          max-width: 100%;
        }
        :host([faded]) {
          opacity: .75;
        }
        .mmp-dropdown {
          padding: 0;
          display: block;
          position: relative;
          min-width: 0;
          max-width: 100%;
        }
        ha-dropdown::part(menu) {
          min-width: 140px;
        }
        ha-dropdown[scrollable]::part(menu) {
          height: calc(var(--mmp-unit) * 5.8);
        }
        ha-dropdown-item {
          min-height: calc(var(--mmp-unit) * 0.8);
          max-width: 230px;
          padding: 0.35em 0.75em;
        }
        .mmp-dropdown__menu {
          position: absolute;
          right: 0;
          top: calc(100% + 2px);
          min-width: 140px;
          max-width: 240px;
          max-height: 320px;
          overflow-y: auto;
          border-radius: 8px;
          background: var(--card-background-color, var(--ha-card-background, #fff));
          color: var(--primary-text-color);
          box-shadow: var(--ha-card-box-shadow, 0 2px 6px rgba(0, 0, 0, 0.25));
          padding: 4px;
          z-index: 1000;
          display: none;
        }
        .mmp-dropdown__menu[open] {
          display: block;
        }
        .mmp-dropdown__item {
          align-items: center;
          background: transparent;
          border: 0;
          border-radius: 6px;
          color: inherit;
          cursor: pointer;
          display: flex;
          font: inherit;
          gap: 8px;
          min-height: calc(var(--mmp-unit) * 0.8);
          padding: 0 10px;
          text-align: left;
          width: 100%;
        }
        .mmp-dropdown__item[selected],
        .mmp-dropdown__item:hover {
          background: rgba(127, 127, 127, 0.15);
        }
        .mmp-dropdown__item__label {
          display: block;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .mmp-dropdown__button {
          display: flex;
          font-size: 1em;
          justify-content: space-between;
          align-items: center;
          height: var(--mmp-unit);
          margin: 0;
          max-width: 100%;
          min-width: 0;
          width: 100%;
          overflow: hidden;
          border-radius: 4px;
          color: var(--mmp-text-color, var(--primary-text-color));
          transition:
            color var(--mmp-transition, 0.28s cubic-bezier(0.21, 0.61, 0.35, 1)),
            border-radius var(--mmp-transition, 0.28s cubic-bezier(0.21, 0.61, 0.35, 1));
        }
        .mmp-dropdown__button.icon {
          border-radius: 50%;
        }
        .mmp-dropdown__button > div {
          display: flex;
          flex: 1;
          justify-content: space-between;
          align-items: center;
          height: calc(var(--mmp-unit) - 4px);
          max-width: 100%;
          min-width: 0;
        }
        .mmp-dropdown__label-wrap {
          display: grid;
          grid-template-columns: 1fr;
          min-width: 0;
          transition:
            grid-template-columns var(--mmp-transition, 0.28s cubic-bezier(0.21, 0.61, 0.35, 1)),
            opacity var(--mmp-transition, 0.28s cubic-bezier(0.21, 0.61, 0.35, 1));
        }
        .mmp-dropdown__label-wrap[collapsed] {
          grid-template-columns: 0fr;
          opacity: 0;
        }
        .mmp-dropdown__label-clip {
          overflow: hidden;
          min-width: 0;
        }
        .mmp-dropdown__label {
          display: block;
          width: max-content;
          max-width: var(--mmp-dropdown-label-max, 100%);
          text-align: left;
          text-transform: none;
        }
        .mmp-dropdown__icon {
          height: auto;
          width: calc(var(--mmp-unit) * .6);
          min-width: calc(var(--mmp-unit) * .6);
        }
        .mmp-dropdown[open] mmp-button ha-icon {
          color: var(--mmp-accent-color);
          transform: rotate(180deg);
        }
      `,
    ];
  }
}

customElements.define('mmp-dropdown', MiniMediaPlayerDropdown);
