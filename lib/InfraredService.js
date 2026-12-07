'use strict';

const { EventEmitter } = require('events');
const Pronto = require('./Pronto');
const Payload = require('./Payload');
const SignalModel = require('./SignalModel');
const Manchester = require('./Manchester');

const FLUSH_GAP_MS = 40;
const LEARN_TIMEOUT_MS = 90000;
const WATCH_TIMEOUT_MS = 20000;
const PRESS_GAP_MS = 250;
const DEFAULT_SENSITIVITY = 0.4;
const GENERIC_CUTOFF = 0.3;
const ASSET_ICON_PREFIX = '/drivers/ir_signal/assets/';
const LEARN_FILTER_KEY = 'learn_families';
const LEARN_SENSITIVITY_KEY = 'learn_sensitivity';

function clampSensitivity(value) {
  const number = parseFloat(value);
  if (Number.isNaN(number)) {
    return DEFAULT_SENSITIVITY;
  }
  if (number < 0) {
    return 0;
  }
  if (number > 0.5) {
    return 0.5;
  }
  return number;
}

function clampLearnSensitivity(value) {
  const number = parseFloat(value);
  if (Number.isNaN(number)) {
    return 0;
  }
  if (number < 0) {
    return 0;
  }
  if (number > 0.5) {
    return 0.5;
  }
  return Math.round(number * 100) / 100;
}

function maxFlipsFor(sensitivity) {
  return Math.round(clampSensitivity(sensitivity) * 5);
}

function commandIdOf(commandArg) {
  if (!commandArg || typeof commandArg !== 'object') {
    return null;
  }
  return commandArg.id ? String(commandArg.id) : null;
}

function commandNameOf(commandArg) {
  if (!commandArg) {
    return null;
  }
  if (typeof commandArg === 'string') {
    return commandArg;
  }
  if (typeof commandArg === 'object' && commandArg.name) {
    return String(commandArg.name);
  }
  return null;
}

function autocompleteIcon(icon) {
  const value = icon ? String(icon) : '';
  if (value.indexOf(ASSET_ICON_PREFIX) === 0) {
    return value;
  }
  return '';
}

function toggleValue(value) {
  return value === 0 || value === 1 ? value : null;
}

class InfraredService extends EventEmitter {
  constructor(app) {
    super();
    this.app = app;
    this.homey = app.homey;
    this._signalHandles = new Map();
    this._receiving = new Set();
    this._devices = new Map();
    this._pending = [];
    this._flushTimer = null;
    this._learn = null;
    this._anyTrigger = null;
    this._onLearnRx = this._onLearnRx.bind(this);
  }

  async init() {
    this._anyTrigger = this.homey.flow.getTriggerCard('any_ir_received');
    this._anyTrigger.registerRunListener((args, state) => {
      if (!state || !state.protocol) {
        return true;
      }
      const sensitivity = clampSensitivity(args && args.sensitivity);
      if (state.protocol === 'generic' && sensitivity < GENERIC_CUTOFF) {
        return false;
      }
      return true;
    });

    this.homey.flow.getActionCard('send_code').registerRunListener(async (args) => {
      const record = this._flowCodeRecord(args && args.code_type, args && args.code);
      return this.transmit(record, {
        repetitions: args && args.repeat,
      });
    });

    this.homey.flow.getActionCard('send_code_toggle').registerRunListener(async (args) => {
      const record = this._flowCodeRecord(args && args.code_type, args && args.code);
      if (!SignalModel.isToggleRecord(record)) {
        throw new Error('This code is not an RC5 or RC6 signal with a toggle bit');
      }
      return this.transmit(record, {
        repetitions: args && args.repeat,
        toggleCount: args && args.toggle,
      });
    });

    const sendStoredCard = this.homey.flow.getActionCard('send_stored');
    sendStoredCard.registerArgumentAutocompleteListener('command', (query, args) => {
      return this._commandSuggestions(query, args, false);
    });
    sendStoredCard.registerRunListener(async (args) => {
      return this._sendStoredFromFlow(args, false);
    });

    const sendStoredToggleCard = this.homey.flow.getActionCard('send_stored_toggle');
    sendStoredToggleCard.registerArgumentAutocompleteListener('command', (query, args) => {
      return this._commandSuggestions(query, args, true);
    });
    sendStoredToggleCard.registerRunListener(async (args) => {
      return this._sendStoredFromFlow(args, true);
    });

    const deviceTrigger = this.homey.flow.getDeviceTriggerCard('ir_signal_received');
    deviceTrigger.registerArgumentAutocompleteListener('command', (query, args) => {
      return this._commandSuggestions(query, args);
    });
    deviceTrigger.registerRunListener((args, state) => {
      return this._deviceTriggerMatches(args, state);
    });

    await this._bindHardware();
    this.app.log('Infrared service ready, profiles bound: ' + this._signalHandles.size + ', receiving: ' + this._receiving.size);
  }

  _flowCodeRecord(codeType, code) {
    if (codeType && codeType !== 'prontohex') {
      throw new Error('Only Pronto Hex is supported by this flow card');
    }
    return SignalModel.createSignalRecord(Pronto.fromPronto(code));
  }

  _resolveDevice(deviceArg, deviceId) {
    if (deviceArg && typeof deviceArg.getStore === 'function') {
      return deviceArg;
    }
    if (typeof deviceArg === 'string' && this._devices.has(deviceArg)) {
      return this._devices.get(deviceArg);
    }
    if (deviceArg && typeof deviceArg === 'object' && deviceArg.id && this._devices.has(deviceArg.id)) {
      return this._devices.get(deviceArg.id);
    }
    if (deviceId && this._devices.has(deviceId)) {
      return this._devices.get(deviceId);
    }
    return null;
  }

  _deviceTriggerMatches(args, state) {
    if (!state) {
      return true;
    }
    const wantedId = commandIdOf(args && args.command);
    const wantedName = commandNameOf(args && args.command);
    if (wantedId && state.buttonId) {
      if (wantedId !== state.buttonId) {
        return false;
      }
    } else if (wantedName && state.command && wantedName !== state.command) {
      return false;
    }
    if (!state.protocol) {
      return true;
    }
    const device = this._resolveDevice(args && args.device, state.deviceId);
    if (!device || typeof device.getStore !== 'function') {
      return true;
    }
    const store = device.getStore();
    const buttons = SignalModel.getButtons(store);
    let button = null;
    if (wantedId) {
      button = buttons.filter((item) => item.id === wantedId)[0] || null;
    }
    if (!button && wantedName) {
      button = buttons.filter((item) => item.name === wantedName)[0] || null;
    }
    if (!button && state.buttonId) {
      button = buttons.filter((item) => item.id === state.buttonId)[0] || null;
    }
    const signals = button
      ? button.signals.filter(Boolean)
      : SignalModel.getSignals(store);
    if (!signals.length) {
      return true;
    }
    const maxFlips = maxFlipsFor(args && args.sensitivity);
    for (let i = 0; i < signals.length; i += 1) {
      if (SignalModel.matchesWith(signals[i], state.protocol, state.payload, maxFlips)) {
        return true;
      }
    }
    return false;
  }

  async _sendStoredFromFlow(args, toggleOnly) {
    const device = this._resolveDevice(args && args.device, null);
    if (!device || typeof device.sendStored !== 'function') {
      return;
    }
    const button = this._resolveButton(device, args && args.command);
    if (!button || !button.signals[0]) {
      return;
    }
    const record = button.signals[0];
    if (toggleOnly && !SignalModel.isToggleRecord(record)) {
      throw new Error('The selected command is not an RC5 or RC6 signal with a toggle bit');
    }
    return device.sendStored({
      buttonId: button.id,
      repetitions: args && args.repeat,
      toggleCount: toggleOnly ? (args && args.toggle) : 1,
    });
  }

  _commandSuggestions(query, args, toggleOnly) {
    const device = this._resolveDevice(args && args.device, null);
    if (!device || typeof device.getStore !== 'function') {
      return [];
    }
    const buttons = SignalModel.getButtons(device.getStore());
    const search = String(query || '').toLowerCase();
    const results = [];
    for (let i = 0; i < buttons.length; i += 1) {
      const button = buttons[i];
      const name = button.name || 'Signal';
      const primary = button.signals[0];
      if (toggleOnly && !SignalModel.isToggleRecord(primary)) {
        continue;
      }
      if (!search || name.toLowerCase().indexOf(search) !== -1) {
        const item = {
          id: button.id,
          name,
        };
        const icon = autocompleteIcon(button.icon);
        if (icon) {
          item.icon = icon;
        }
        results.push(item);
      }
    }
    return results;
  }

  _resolveButton(device, commandArg) {
    const buttons = SignalModel.getButtons(device.getStore());
    if (!buttons.length) {
      return null;
    }
    const id = commandIdOf(commandArg);
    if (id) {
      const byId = buttons.filter((button) => button.id === id)[0];
      if (byId) {
        return byId;
      }
    }
    const name = commandNameOf(commandArg);
    if (name) {
      const byName = buttons.filter((button) => button.name === name)[0];
      if (byName) {
        return byName;
      }
    }
    return buttons[0];
  }

  _platformInfo() {
    const platform = this.homey && this.homey.platform ? this.homey.platform : 'local';
    const rawVersion = this.homey && this.homey.platformVersion;
    const parsedVersion = rawVersion === undefined || rawVersion === null ? 1 : Number(rawVersion);
    const platformVersion = Number.isNaN(parsedVersion) ? 1 : parsedVersion;
    return { platform, platformVersion };
  }

  supportsReceiver() {
    const info = this._platformInfo();
    return info.platform === 'local' && info.platformVersion === 1;
  }

  supportsSatelliteMode() {
    const info = this._platformInfo();
    return info.platform === 'cloud' || info.platformVersion >= 2;
  }

  _getSignalHandle(id) {
    if (!id || Pronto.RECEIVER_SIGNALS.indexOf(id) === -1) {
      return null;
    }
    if (this._signalHandles.has(id)) {
      return this._signalHandles.get(id);
    }
    try {
      const signal = this.homey.rf.getSignalInfrared(id);
      this._signalHandles.set(id, signal);
      return signal;
    } catch (error) {
      this.app.error('IR signal bind failed', id, error);
      return null;
    }
  }

  async _bindHardware() {
    const ids = Pronto.RECEIVER_SIGNALS;
    const canReceive = this.supportsReceiver();
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      const signal = this._getSignalHandle(id);
      if (!signal || !canReceive) {
        continue;
      }
      try {
        signal.on('payload', (payload, first) => {
          this._onPayload(id, payload, first);
        });
        await signal.enableRX();
        this._receiving.add(id);
      } catch (error) {
        this.app.error('IR receive could not be enabled', id, error);
      }
    }
  }

  isReceiverReady() {
    return this._receiving.size > 0;
  }

  registerDevice(device) {
    this._devices.set(device.getData().id, device);
  }

  unregisterDevice(device) {
    this._devices.delete(device.getData().id);
  }

  getDevices() {
    return Array.from(this._devices.values());
  }

  familyOptions() {
    return Pronto.FAMILIES.map((family) => ({ id: family.id, label: family.label }));
  }

  _cleanFamilies(list) {
    const known = Pronto.familyIds();
    const source = Array.isArray(list) ? list.map((item) => String(item)) : [];
    if (!source.length || source.indexOf('all') !== -1) {
      return known.slice();
    }
    const clean = known.filter((id) => source.indexOf(id) !== -1);
    return clean.length ? clean : known.slice();
  }

  getLearnFamilies() {
    let stored = null;
    try {
      stored = this.homey.settings.get(LEARN_FILTER_KEY);
    } catch (error) {
      stored = null;
    }
    return this._cleanFamilies(stored);
  }

  setLearnFamilies(list) {
    const clean = this._cleanFamilies(list);
    try {
      this.homey.settings.set(LEARN_FILTER_KEY, clean);
    } catch (error) {
      this.app.error(error);
    }
    if (this._learn) {
      this._learn.families = clean;
    }
    return clean;
  }

  getLearnSensitivity() {
    let stored = null;
    try {
      stored = this.homey.settings.get(LEARN_SENSITIVITY_KEY);
    } catch (error) {
      stored = null;
    }
    return clampLearnSensitivity(stored);
  }

  setLearnSensitivity(value) {
    const clean = clampLearnSensitivity(value);
    try {
      this.homey.settings.set(LEARN_SENSITIVITY_KEY, clean);
    } catch (error) {
      this.app.error(error);
    }
    if (this._learn) {
      this._learn.sensitivity = clean;
    }
    return clean;
  }

  _learnedDetails(protocol, payload) {
    const learned = Pronto.fromLearn(protocol, payload);
    return {
      pronto: learned.pronto || '',
      carrier: learned.carrier || 38000,
      timings: Array.isArray(learned.timings) ? learned.timings.slice() : [],
    };
  }

  _onPayload(signalId, payload, first) {
    let protocol = signalId;
    let bits = [];
    let toggle = null;
    if (Manchester.isSignal(signalId)) {
      const decoded = Manchester.decodeWords(signalId, payload);
      if (!decoded) {
        this.app.log('Ignored ' + signalId + ' frame that is not valid biphase data: ' + Payload.toString(payload));
        return;
      }
      protocol = decoded.protocol;
      bits = decoded.bits;
      toggle = toggleValue(decoded.toggle);
    } else {
      bits = Payload.normalize(payload);
    }
    if (!bits.length) {
      return;
    }
    let details;
    try {
      details = this._learnedDetails(protocol, bits);
    } catch (error) {
      const meta = Pronto.PROTOCOL_META[protocol] || Pronto.PROTOCOL_META.generic;
      const built = Pronto.timingsFromPayload(protocol, bits);
      details = {
        pronto: '',
        carrier: built.carrier || meta.carrier || 38000,
        timings: Array.isArray(built.timings) ? built.timings.slice() : [],
      };
    }
    this._pending.push({
      protocol,
      signal: signalId,
      payload: bits,
      toggle,
      first: Boolean(first),
      at: Date.now(),
      pronto: details.pronto,
      carrier: details.carrier,
      timings: details.timings,
    });
    if (this._flushTimer) {
      return;
    }
    this._flushTimer = setTimeout(() => {
      this._flushTimer = null;
      this._flushPending();
    }, FLUSH_GAP_MS);
  }

  _flushPending() {
    if (!this._pending.length) {
      return;
    }
    const batch = this._pending.slice();
    this._pending = [];
    batch.sort((a, b) => Pronto.priorityOf(a.protocol) - Pronto.priorityOf(b.protocol));
    const seen = {};
    const candidates = [];
    batch.forEach((item) => {
      const key = Payload.toKey(item.protocol, item.payload);
      if (seen[key]) {
        seen[key].first = seen[key].first || item.first;
        return;
      }
      seen[key] = item;
      candidates.push(item);
    });
    const event = candidates[0];
    if (!event.pronto || !event.timings || !event.timings.length || !event.carrier) {
      const details = this._learnedDetails(event.protocol, event.payload);
      event.pronto = details.pronto;
      event.carrier = details.carrier;
      event.timings = details.timings;
    }
    event.candidates = candidates;
    this.emit('rx', event);
    this._dispatch(event).catch((error) => this.app.error(error));
  }

  async _dispatch(event) {
    if (this._anyTrigger) {
      try {
        await this._anyTrigger.trigger({
          protocol: event.protocol || 'unknown',
          payload: Payload.toString(event.payload),
          pronto: event.pronto || '',
        }, {
          protocol: event.protocol || 'unknown',
          payload: Payload.normalize(event.payload),
          carrier: event.carrier || 38000,
          timings: Array.isArray(event.timings) ? event.timings.slice() : [],
        });
      } catch (error) {
        this.app.error(error);
      }
    }
    this._devices.forEach((device) => {
      try {
        device.onInfraredEvent(event);
      } catch (error) {
        this.app.error(error);
      }
    });
  }

  startLearn(options) {
    this.stopLearn();
    const families = options && Array.isArray(options.families)
      ? this.setLearnFamilies(options.families)
      : this.getLearnFamilies();
    const session = {
      referenceKey: null,
      referenceProtocol: null,
      referenceBits: [],
      referenceEvent: null,
      referenceToggle: null,
      lastEvent: null,
      toggleValues: [],
      presses: 0,
      families,
      sensitivity: this.getLearnSensitivity(),
    };
    this._learn = session;
    this.on('rx', this._onLearnRx);
    session.timer = setTimeout(() => {
      if (this._learn === session) {
        this.stopLearn();
        this.emit('learn_timeout');
      }
    }, LEARN_TIMEOUT_MS);
    return families;
  }

  stopLearn() {
    if (!this._learn) {
      return;
    }
    clearTimeout(this._learn.timer);
    this._learn = null;
    this.removeListener('rx', this._onLearnRx);
  }

  getLearnState() {
    return this._learn || null;
  }

  _summaryOf(event) {
    if (!event) {
      return null;
    }
    let details = event;
    if (!details.pronto || !details.carrier || !details.timings || !details.timings.length) {
      details = Object.assign({}, event, this._learnedDetails(event.protocol, event.payload));
    }
    return {
      protocol: details.protocol,
      signal: details.signal || details.protocol,
      label: Pronto.label(details.protocol),
      payload: Payload.toString(details.payload),
      matchPayload: Payload.toString(Manchester.matchBits(details.protocol, details.payload)),
      pronto: details.pronto || '',
      carrier: details.carrier || 38000,
      timings: Array.isArray(details.timings) ? details.timings.slice() : [],
      toggle: toggleValue(details.toggle),
      detail: Manchester.describe(details.protocol, details.payload),
    };
  }

  _pickForLearn(session, event) {
    const candidates = Array.isArray(event.candidates) && event.candidates.length
      ? event.candidates
      : [event];
    for (let i = 0; i < candidates.length; i += 1) {
      const family = Pronto.familyOf(candidates[i].protocol);
      if (family && session.families.indexOf(family) !== -1) {
        return candidates[i];
      }
    }
    return null;
  }

  _onLearnRx(event) {
    const session = this._learn;
    if (!session) {
      return;
    }
    const chosen = this._pickForLearn(session, event);
    if (!chosen || !chosen.first) {
      return;
    }
    const key = Payload.toKey(chosen.protocol, Manchester.matchBits(chosen.protocol, chosen.payload));
    const bits = Manchester.matchBits(chosen.protocol, chosen.payload);
    const toggle = toggleValue(chosen.toggle);
    const firstCapture = session.referenceKey === null;
    const maxFlips = maxFlipsFor(session.sensitivity);
    const matchesReference = firstCapture || (
      session.referenceProtocol === chosen.protocol
      && Payload.similarWithin(session.referenceBits, bits, maxFlips)
    );
    if (firstCapture) {
      session.referenceKey = key;
      session.referenceProtocol = chosen.protocol;
      session.referenceBits = bits;
      session.referenceEvent = chosen;
      session.referenceToggle = toggle;
    }
    session.lastEvent = chosen;
    if (matchesReference) {
      session.presses += 1;
      if (toggle !== null && session.toggleValues.indexOf(toggle) === -1) {
        session.toggleValues.push(toggle);
      }
    }
    const toggleRequired = session.referenceToggle !== null;
    const toggleComplete = !toggleRequired || session.toggleValues.length === 2;
    const toggleChanged = matchesReference
      && toggleRequired
      && toggle !== null
      && toggle !== session.referenceToggle;
    const summary = this._summaryOf(chosen);
    this.emit('learn_progress', Object.assign({
      changed: firstCapture || !matchesReference,
      matchesReference,
      toggleChanged,
      toggleRequired,
      toggleComplete,
      referenceToggle: session.referenceToggle,
      observedToggles: session.toggleValues.slice(),
      presses: session.presses,
    }, summary));
  }

  watch(signalRecords, options) {
    const list = Array.isArray(signalRecords) ? signalRecords : [signalRecords];
    const timeout = (options && options.timeout) || WATCH_TIMEOUT_MS;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        this.removeListener('rx', onRx);
        resolve(result);
      };
      const onRx = (event) => {
        const candidates = Array.isArray(event.candidates) && event.candidates.length
          ? event.candidates
          : [event];
        let matched = null;
        let match = null;
        for (let c = 0; c < candidates.length && !matched; c += 1) {
          for (let i = 0; i < list.length; i += 1) {
            const result = SignalModel.matchResult(
              list[i],
              candidates[c].protocol,
              candidates[c].payload
            );
            if (result.matched) {
              matched = candidates[c];
              match = result;
              break;
            }
          }
        }
        const toggleVariant = Boolean(match && match.toggleVariant);
        this.emit('watch_progress', Object.assign({
          matched: Boolean(matched),
          toggleVariant,
        }, this._summaryOf(matched || event)));
        if (matched) {
          finish({ matched: true, received: true, toggleVariant });
        }
      };
      const timer = setTimeout(() => {
        finish({ matched: false, received: false, toggleVariant: false });
      }, timeout);
      this.on('rx', onRx);
    });
  }

  async transmit(record, options) {
    if (!record) {
      throw new Error('No IR signal is stored');
    }
    const opts = options || {};
    const explicitRepeat = SignalModel.parseOptionalRepeat(opts.repetitions);
    const repetitions = explicitRepeat !== null
      ? explicitRepeat
      : SignalModel.clampRepeat(record.repetitions);
    const fixedToggle = Boolean(record.toggleDescriptor && record.toggleDescriptor.mode === 'none');
    const toggleCount = SignalModel.isToggleRecord(record)
      ? SignalModel.clampToggleCount(opts.toggleCount)
      : 1;
    let protocol = record.protocol || null;
    let bits = Payload.normalize(record.payload);
    const directSupported = Boolean(
      protocol
      && bits.length
      && (Manchester.isProtocol(protocol) || this._getSignalHandle(protocol))
    );
    if (!directSupported && record.pronto) {
      const parsed = Pronto.fromPronto(record.pronto);
      protocol = parsed.protocol;
      bits = Payload.normalize(parsed.payload);
    }
    if (!protocol || !bits.length) {
      throw new Error('This IR code cannot be sent with the available Homey IR profiles');
    }
    const plan = [];
    if (Manchester.isProtocol(protocol)) {
      for (let i = 0; i < toggleCount; i += 1) {
        const toggle = fixedToggle ? null : i % 2;
        const encoded = Manchester.encodeFrame(protocol, bits, toggle);
        if (!encoded || !this._getSignalHandle(encoded.signal)) {
          throw new Error('This ' + Pronto.label(protocol) + ' code cannot be encoded for the Homey IR transmitter');
        }
        plan.push({
          signal: encoded.signal,
          frame: encoded.frame.slice(),
          toggle,
        });
      }
    } else {
      if (!this._getSignalHandle(protocol)) {
        throw new Error('This IR code cannot be sent with the available Homey IR profiles');
      }
      plan.push({
        signal: protocol,
        frame: bits.slice(),
        toggle: null,
      });
    }
    const useDevice = Boolean(opts.device && this.supportsSatelliteMode());
    for (let i = 0; i < plan.length; i += 1) {
      const transmission = plan[i];
      const signal = this._getSignalHandle(transmission.signal);
      if (!signal) {
        throw new Error('This IR code cannot be sent with the available Homey IR profiles');
      }
      const txOptions = { repetitions };
      if (useDevice) {
        txOptions.device = opts.device;
      }
      await signal.tx(transmission.frame, txOptions);
      if (i < plan.length - 1) {
        await this.sleep(PRESS_GAP_MS);
      }
    }
    const result = {
      method: 'frame',
      protocol,
      signal: plan[plan.length - 1].signal,
      repetitions,
      toggleCount,
      toggles: plan
        .filter((item) => item.toggle !== null)
        .map((item) => item.toggle),
      frames: plan.map((item) => ({
        signal: item.signal,
        frame: item.frame.slice(),
        toggle: item.toggle,
      })),
    };
    try {
      this.emit('transmit', result);
    } catch (error) {
      this.app.error(error);
    }
    return result;
  }

  parsePronto(code) {
    return Pronto.fromPronto(code);
  }

  sleep(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }
}

module.exports = InfraredService;
