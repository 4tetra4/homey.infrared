'use strict';

const fs = require('fs');
const path = require('path');
const Homey = require('homey');
const Pronto = require('../../lib/Pronto');
const Payload = require('../../lib/Payload');
const SignalModel = require('../../lib/SignalModel');
const Manchester = require('../../lib/Manchester');
const ButtonCapabilities = require('../../lib/ButtonCapabilities');

const MAX_SVG_LENGTH = 200000;
const MATCH_MAX_FLIPS = 3;
const DUPLICATE_WINDOW_MS = 400;
const DRIVER_ASSETS_PREFIX = '/drivers/ir_signal/assets';
const DEFAULT_DEVICE_ICON = '/icon.svg';

function toDeviceIcon(iconPath) {
  if (!iconPath) {
    return DEFAULT_DEVICE_ICON;
  }
  const value = String(iconPath);
  if (value.indexOf('/userdata/') === 0) {
    return value;
  }
  if (value.indexOf(DRIVER_ASSETS_PREFIX) === 0) {
    return value.slice(DRIVER_ASSETS_PREFIX.length) || DEFAULT_DEVICE_ICON;
  }
  if (value.charAt(0) === '/') {
    return value;
  }
  return '/' + value;
}

class IrSignalDevice extends Homey.Device {
  async onInit() {
    this._lastKey = '';
    this._lastAt = 0;
    this._boundCapabilities = [];
    this._onOffCapabilityBound = false;
    this.homey.app.infrared.registerDevice(this);
    if (SignalModel.isMulti(this.getStore())) {
      await this._migrateCommandIcons();
      await this.syncOnOffCapability();
      await this.syncButtonCapabilities();
    } else {
      await this.syncOnOffCapability();
      this.registerCapabilityListener('button', async () => {
        try {
          await this.sendStored({});
        } catch (error) {
          this.error(error);
        }
      });
    }
    await this._migrateRepetitions();
    await this._syncLearnSensitivity();
  }

  async _migrateRepetitions() {
    const rawStore = this.getStore() || {};
    const normalized = SignalModel.normalizeStore(rawStore);
    if (rawStore.defaultRepetitions === undefined || rawStore.defaultRepetitions === null) {
      if (rawStore.version !== 2) {
        await this.setStoreValue('version', normalized.version);
        await this.setStoreValue('remoteIcon', normalized.remoteIcon);
        await this.setStoreValue('onCommandId', normalized.onCommandId);
        await this.setStoreValue('offCommandId', normalized.offCommandId);
        await this.setStoreValue('isRemote', normalized.isRemote);
      }
      await this.setStoreValue('defaultRepetitions', normalized.defaultRepetitions);
      await this.setStoreValue('buttons', normalized.buttons);
    }
    await this._syncDefaultRepetitions(normalized.defaultRepetitions);
  }

  async _migrateCommandIcons() {
    const buttons = SignalModel.getButtons(this.getStore());
    let changed = false;
    let driver = null;
    try {
      driver = this.homey.drivers.getDriver('ir_signal');
    } catch (error) {
      driver = null;
    }
    if (!driver || typeof driver.saveCommandIcon !== 'function') {
      return;
    }
    for (let i = 0; i < buttons.length; i += 1) {
      const icon = String(buttons[i].icon || '');
      if (icon.indexOf('/userdata/') !== 0 || ButtonCapabilities.customSlotOf(icon) !== null) {
        continue;
      }
      try {
        const absolute = path.resolve(icon);
        if (absolute.indexOf('/userdata/') !== 0) {
          continue;
        }
        const svg = await fs.promises.readFile(absolute, 'utf8');
        buttons[i].icon = await driver.saveCommandIcon(svg);
        changed = true;
      } catch (error) {
        this.error(error);
      }
    }
    if (changed) {
      await this.setStoreValue('buttons', buttons);
    }
  }

  async syncOnOffCapability(store) {
    const currentStore = store || this.getStore();
    const onOff = SignalModel.getOnOff(currentStore);
    const buttonIds = SignalModel.getButtons(currentStore).map((button) => button.id);
    const hasAssignedCommand = buttonIds.indexOf(onOff.onCommandId) !== -1
      || buttonIds.indexOf(onOff.offCommandId) !== -1;
    const shouldHaveOnOff = SignalModel.isMulti(currentStore) && hasAssignedCommand;
    if (shouldHaveOnOff && !this.hasCapability('onoff')) {
      await this.addCapability('onoff');
    }
    if (!shouldHaveOnOff && this.hasCapability('onoff')) {
      await this.removeCapability('onoff');
      this._onOffCapabilityBound = false;
      return;
    }
    if (!shouldHaveOnOff || this._onOffCapabilityBound) {
      return;
    }
    this.registerCapabilityListener('onoff', async (value) => {
      return this._sendOnOff(Boolean(value));
    });
    this._onOffCapabilityBound = true;
    const value = this.getCapabilityValue('onoff');
    if (value !== true && value !== false) {
      await this.setCapabilityValue('onoff', false);
    }
  }

  async syncButtonCapabilities() {
    const store = this.getStore();
    if (!SignalModel.isMulti(store)) {
      return;
    }
    const buttons = SignalModel.getButtons(store);
    const active = [];
    for (let i = 0; i < buttons.length; i += 1) {
      const chosen = await this._ensureButtonCapability(buttons[i]);
      if (chosen) {
        active.push({ capability: chosen, title: buttons[i].name || 'Command' });
      }
    }
    const activeIds = active.map((item) => item.capability);
    const current = this.getCapabilities().filter((id) => ButtonCapabilities.isButtonCapability(id));
    for (let i = 0; i < current.length; i += 1) {
      if (activeIds.indexOf(current[i]) === -1) {
        try {
          await this.removeCapability(current[i]);
          this._boundCapabilities = this._boundCapabilities.filter((id) => id !== current[i]);
        } catch (error) {
          this.error(error);
        }
      }
    }
    for (let i = 0; i < active.length; i += 1) {
      const item = active[i];
      if (this._capabilityTitleOf(item.capability) !== item.title) {
        try {
          await this.setCapabilityOptions(item.capability, { title: { en: item.title } });
        } catch (error) {
          this.error(error);
        }
      }
    }
    this._bindButtonCapabilities();
  }

  async _ensureButtonCapability(button) {
    const preferred = ButtonCapabilities.capabilityFor(button);
    const fallback = ButtonCapabilities.fallbackCapabilityFor(button);
    if (!preferred) {
      return null;
    }
    if (this.hasCapability(preferred)) {
      return preferred;
    }
    try {
      await this.addCapability(preferred);
      return preferred;
    } catch (error) {
      this.log('The icon capability ' + preferred + ' could not be added, a plain button is used instead');
    }
    if (this.hasCapability(fallback)) {
      return fallback;
    }
    try {
      await this.addCapability(fallback);
      return fallback;
    } catch (error) {
      this.error(error);
    }
    return null;
  }

  _capabilityTitleOf(capabilityId) {
    let options = null;
    try {
      options = this.getCapabilityOptions(capabilityId);
    } catch (error) {
      return null;
    }
    if (!options || !options.title) {
      return null;
    }
    if (typeof options.title === 'string') {
      return options.title;
    }
    return options.title.en || null;
  }

  _bindButtonCapabilities() {
    const capabilities = this.getCapabilities().filter((id) => ButtonCapabilities.isButtonCapability(id));
    for (let i = 0; i < capabilities.length; i += 1) {
      const capability = capabilities[i];
      if (this._boundCapabilities.indexOf(capability) !== -1) {
        continue;
      }
      this._boundCapabilities.push(capability);
      this.registerCapabilityListener(capability, async () => {
        await this.sendStored({ buttonId: ButtonCapabilities.buttonIdOf(capability) });
      });
    }
  }

  async _sendOnOff(on) {
    const onOff = SignalModel.getOnOff(this.getStore());
    const buttonId = on ? onOff.onCommandId : onOff.offCommandId;
    if (!buttonId) {
      this.log('No ' + (on ? 'on' : 'off') + ' command is assigned to this remote');
      return { method: 'none', on };
    }
    return this.sendStored({ buttonId });
  }

  async onDeleted() {
    this.homey.app.infrared.unregisterDevice(this);
  }

  getPrimarySignal() {
    return SignalModel.getPrimary(this.getStore());
  }

  getReceiveSignals() {
    const signals = SignalModel.getSignals(this.getStore());
    const result = [];
    for (let i = 0; i < signals.length; i += 1) {
      if (signals[i].rxEnabled !== false && signals[i].rxSupported) {
        result.push(signals[i]);
      }
    }
    return result;
  }

  exportSignal() {
    const store = SignalModel.normalizeStore(this.getStore());
    const buttons = store.buttons;
    const settings = this.getSettings();
    const onOff = SignalModel.getOnOff(store);
    return {
      name: this.getName(),
      isMulti: store.isRemote,
      remoteIcon: SignalModel.getDeviceIcon(store) || '',
      defaultRepetitions: store.defaultRepetitions,
      onCommandId: onOff.onCommandId,
      offCommandId: onOff.offCommandId,
      buttons: buttons.map((button) => this._buttonSummary(button, store.defaultRepetitions)),
      listen: settings.listen !== false,
    };
  }

  _buttonSummary(button, defaultRepetitions) {
    const record = button.signals[0];
    const baseRepeat = SignalModel.clampRepeat(defaultRepetitions);
    const repetitionsOverride = record ? SignalModel.parseOptionalRepeat(record.repetitionsOverride) : null;
    const repetitions = repetitionsOverride !== null ? repetitionsOverride : baseRepeat;
    return {
      id: button.id,
      name: button.name,
      icon: button.icon || '',
      pronto: record ? (record.pronto || '') : '',
      protocol: record ? (record.protocol || '') : '',
      label: record ? Pronto.label(record.protocol) : '',
      payload: record ? Payload.toString(record.payload) : '',
      detail: record ? Manchester.describe(record.protocol, record.payload) : '',
      carrier: record ? (record.carrier || 0) : 0,
      timings: record && Array.isArray(record.timings) ? record.timings.slice() : [],
      toggleable: Boolean(record && SignalModel.isToggleRecord(record)),
      toggleDescriptor: record ? (record.toggleDescriptor || null) : null,
      repetitions,
      repetitionsOverride,
      rxSupported: record ? Boolean(record.rxSupported) : false,
      listen: record ? record.rxEnabled !== false : true,
    };
  }

  async sendStored(options) {
    const opts = options || {};
    const store = SignalModel.normalizeStore(this.getStore());
    const button = SignalModel.getButton(store, opts.buttonId);
    if (!button || !button.signals[0]) {
      throw new Error('No IR command is stored');
    }
    const record = button.signals[0];
    const repetitions = SignalModel.resolveButtonRepetitions(store, button, opts.repetitions);
    return this.homey.app.infrared.transmit(record, {
      repetitions,
      toggleCount: opts.toggleCount,
      device: this,
    });
  }

  async _saveIcon(svg) {
    const text = String(svg);
    if (text.indexOf('<svg') === -1) {
      throw new Error('The selected file is not a valid SVG');
    }
    if (text.length > MAX_SVG_LENGTH) {
      throw new Error('The SVG file is too large');
    }
    const id = SignalModel.createId();
    const relative = 'icons/' + id + '.svg';
    const absolute = path.join('/userdata', relative);
    await fs.promises.mkdir(path.dirname(absolute), { recursive: true });
    await fs.promises.writeFile(absolute, text, 'utf8');
    return '/userdata/' + relative;
  }

  async _resolveButtonIcon(item) {
    if (item.icon && String(item.icon).indexOf('<svg') !== -1) {
      const driver = this.homey.drivers.getDriver('ir_signal');
      return driver.saveCommandIcon(item.icon);
    }
    if (item.icon) {
      return String(item.icon);
    }
    if (item.clearIcon) {
      return null;
    }
    const existing = SignalModel.getButton(this.getStore(), item.id);
    return existing ? (existing.icon || null) : null;
  }

  _storedRecord(buttonId) {
    const buttons = SignalModel.getButtons(this.getStore());
    const button = buttons.filter((item) => item.id === buttonId)[0];
    return button && button.signals[0] ? button.signals[0] : null;
  }

  async updateFromRepair(data) {
    const currentStore = SignalModel.normalizeStore(this.getStore());
    const isMulti = currentStore.isRemote;
    const defaultRepetitions = SignalModel.clampRepeat(
      data.defaultRepetitions === undefined || data.defaultRepetitions === null || data.defaultRepetitions === ''
        ? currentStore.defaultRepetitions
        : data.defaultRepetitions
    );
    const list = Array.isArray(data.buttons) ? data.buttons : [];
    const buttons = [];
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      let parsed;
      try {
        parsed = Pronto.fromPronto(item.pronto);
      } catch (error) {
        throw new Error('The Pronto Hex code is invalid for ' + (item.name || 'a command'));
      }
      const previous = this._storedRecord(item.id);
      let repetitionsOverride = null;
      if (isMulti) {
        if (Object.prototype.hasOwnProperty.call(item, 'repetitionsOverride')) {
          repetitionsOverride = SignalModel.parseOptionalRepeat(item.repetitionsOverride);
        } else if (previous) {
          repetitionsOverride = SignalModel.parseOptionalRepeat(previous.repetitionsOverride);
        }
      }
      const repetitions = repetitionsOverride !== null ? repetitionsOverride : defaultRepetitions;
      const base = {
        repetitions,
        repetitionsOverride,
        rxEnabled: item.listen === undefined
          ? (!previous || previous.rxEnabled !== false)
          : item.listen !== false,
        name: item.name,
        toggleDescriptor: item.toggleDescriptor || null,
      };
      const icon = await this._resolveButtonIcon(item);
      buttons.push({
        id: item.id || SignalModel.createId(),
        name: (item.name && String(item.name).trim()) || 'Signal',
        icon,
        signals: [Object.assign({}, parsed, base)],
      });
    }
    if (!buttons.length) {
      throw new Error('At least one command is required');
    }
    let remoteIcon = null;
    if (data.remoteIcon && String(data.remoteIcon).indexOf('<svg') !== -1) {
      remoteIcon = await this._saveIcon(data.remoteIcon);
    } else if (data.remoteIcon) {
      remoteIcon = String(data.remoteIcon);
    } else if (data.keepRemoteIcon !== false) {
      remoteIcon = SignalModel.getDeviceIcon(currentStore);
    }
    const onOff = SignalModel.getOnOff(currentStore);
    const buttonIds = buttons.map((button) => button.id);
    const requestedOnCommandId = data.hasOnOff
      ? (data.onCommandId || null)
      : (onOff.onCommandId || null);
    const requestedOffCommandId = data.hasOnOff
      ? (data.offCommandId || null)
      : (onOff.offCommandId || null);
    const onCommandId = buttonIds.indexOf(requestedOnCommandId) === -1 ? null : requestedOnCommandId;
    const offCommandId = buttonIds.indexOf(requestedOffCommandId) === -1 ? null : requestedOffCommandId;
    const store = SignalModel.buildStore(
      buttons,
      remoteIcon,
      onCommandId,
      offCommandId,
      isMulti,
      defaultRepetitions
    );
    await this.setStoreValue('version', store.version);
    await this.setStoreValue('buttons', store.buttons);
    await this.setStoreValue('remoteIcon', store.remoteIcon);
    await this.setStoreValue('onCommandId', store.onCommandId);
    await this.setStoreValue('offCommandId', store.offCommandId);
    await this.setStoreValue('isRemote', store.isRemote);
    await this.setStoreValue('defaultRepetitions', store.defaultRepetitions);
    const deviceName = (data.name && String(data.name).trim()) || this.getName();
    if (deviceName !== this.getName()) {
      await this._applyName(deviceName);
    }
    await this._applyIcon(store);
    await this.syncOnOffCapability(store);
    await this.syncButtonCapabilities();
    await this._syncDefaultRepetitions(store.defaultRepetitions);
    await this._syncLearnSensitivity();
    return this.exportSignal();
  }

  async _applyName(name) {
    if (typeof this.setName !== 'function') {
      this.log('Homey does not allow an app to rename a device, the name stays as it is');
      return;
    }
    try {
      await this.setName(name);
    } catch (error) {
      this.log('The device name could not be updated, it stays as it is');
    }
  }

  async _applyIcon(store) {
    if (typeof this.setIcon !== 'function') {
      this.log('Homey does not allow an app to change the icon of an added device, the icon is used for new devices');
      return;
    }
    const stored = store.remoteIcon || (store.buttons[0] && store.buttons[0].icon) || null;
    if (!stored) {
      return;
    }
    const value = String(stored);
    const icon = (value.indexOf('/userdata/') === 0 || value.indexOf('/drivers/') === 0)
      ? value
      : toDeviceIcon(value);
    try {
      await this.setIcon(icon);
    } catch (error) {
      this.log('The device icon could not be updated, it stays as it was chosen while pairing');
    }
  }

  async _syncDefaultRepetitions(value) {
    const clean = SignalModel.clampRepeat(value);
    if (this.getSettings().default_repetitions === clean) {
      return;
    }
    try {
      await this.setSettings({ default_repetitions: clean });
    } catch (error) {
      this.log('The default repetition count could not be written to the device settings');
    }
  }

  async applyLearnSensitivity(value) {
    if (this.getSettings().learn_sensitivity === value) {
      return;
    }
    try {
      await this.setSettings({ learn_sensitivity: value });
    } catch (error) {
      this.log('The IR recording sensitivity could not be written to the device settings');
    }
  }

  async _syncLearnSensitivity() {
    const service = this.homey.app && this.homey.app.infrared;
    if (!service || typeof service.getLearnSensitivity !== 'function') {
      return;
    }
    await this.applyLearnSensitivity(service.getLearnSensitivity());
  }

  async onSettings({ newSettings, changedKeys }) {
    const keys = Array.isArray(changedKeys) ? changedKeys : [];
    if (keys.indexOf('default_repetitions') !== -1) {
      const value = SignalModel.clampRepeat(newSettings.default_repetitions);
      const updated = SignalModel.setDefaultRepetitions(this.getStore(), value);
      await this.setStoreValue('version', updated.version);
      await this.setStoreValue('defaultRepetitions', updated.defaultRepetitions);
      await this.setStoreValue('buttons', updated.buttons);
      if (newSettings.default_repetitions !== value) {
        const schedule = typeof this.homey.setTimeout === 'function'
          ? this.homey.setTimeout.bind(this.homey)
          : setTimeout;
        schedule(() => {
          this._syncDefaultRepetitions(value).catch((error) => this.error(error));
        }, 0);
      }
    }
    if (keys.indexOf('learn_sensitivity') !== -1) {
      const service = this.homey.app && this.homey.app.infrared;
      if (service && typeof service.setLearnSensitivity === 'function') {
        const value = service.setLearnSensitivity(newSettings.learn_sensitivity);
        if (this.getSettings().learn_sensitivity !== value) {
          await this.setSettings({ learn_sensitivity: value });
        }
        try {
          const driver = this.homey.drivers.getDriver('ir_signal');
          if (driver && typeof driver.syncLearnSensitivity === 'function') {
            await driver.syncLearnSensitivity();
          }
        } catch (error) {
          this.error(error);
        }
      }
    }
  }

  _findMatch(event) {
    const buttons = SignalModel.getButtons(this.getStore());
    const candidates = Array.isArray(event.candidates) && event.candidates.length
      ? event.candidates
      : [event];
    for (let flips = 0; flips <= MATCH_MAX_FLIPS; flips += 1) {
      for (let c = 0; c < candidates.length; c += 1) {
        const candidate = candidates[c];
        for (let i = 0; i < buttons.length; i += 1) {
          const signal = buttons[i].signals[0];
          if (signal && SignalModel.matchesWith(signal, candidate.protocol, candidate.payload, flips)) {
            return { button: buttons[i], signal, event: candidate };
          }
        }
      }
    }
    return null;
  }

  onInfraredEvent(event) {
    const settings = this.getSettings();
    if (settings.listen === false || !event.first) {
      return;
    }
    const match = this._findMatch(event);
    if (!match) {
      return;
    }
    const received = match.event;
    const key = received.protocol + ':' + Payload.toString(received.payload);
    const now = Date.now();
    if (key === this._lastKey && now - this._lastAt < DUPLICATE_WINDOW_MS) {
      return;
    }
    this._lastKey = key;
    this._lastAt = now;
    const record = match.signal;
    const button = match.button;
    this.homey.flow
      .getDeviceTriggerCard('ir_signal_received')
      .trigger(this, {}, {
        protocol: received.protocol || 'unknown',
        payload: Payload.normalize(received.payload),
        pronto: received.pronto || record.pronto || '',
        carrier: received.carrier || record.carrier || 38000,
        deviceId: this.getData().id,
        buttonId: button ? button.id : null,
        command: button ? button.name : null,
      })
      .catch((error) => this.error(error));
  }

}

module.exports = IrSignalDevice;
