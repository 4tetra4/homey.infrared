'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Homey = require('homey');
const Pronto = require('../../lib/Pronto');
const Payload = require('../../lib/Payload');
const SignalModel = require('../../lib/SignalModel');
const CodeFormats = require('../../lib/CodeFormats');
const Manchester = require('../../lib/Manchester');
const ButtonCapabilities = require('../../lib/ButtonCapabilities');

const MAX_SVG_LENGTH = 200000;
const COMMAND_ICON_REGISTRY_KEY = 'command_icon_registry';
const SEND_DEFAULTS_KEY = 'send_defaults';
const DEFAULT_SEND_REPETITIONS = 5;
const DEFAULT_SEND_TOGGLE_COUNT = 1;
const DRIVER_ASSETS_PREFIX = '/drivers/ir_signal/assets';
const DEFAULT_DEVICE_ICON = '/icon.svg';
const STANDARD_ICON = DRIVER_ASSETS_PREFIX + '/icon.svg';
const STANDARD_REMOTE_ICON = DRIVER_ASSETS_PREFIX + '/icon.svg';
const STANDARD_ICONS = [
  { id: 'icon', label: 'Icon' },
  { id: 'power', label: 'Power' },
  { id: 'home', label: 'Home' },
  { id: 'OK', label: 'OK' },
  { id: 'TV', label: 'TV' },
  { id: 'aux2', label: 'AUX' },
  { id: 'menu', label: 'Menu' },
  { id: 'return', label: 'Back' },
  { id: 'play', label: 'Play' },
  { id: 'stop', label: 'Stop' },
  { id: 'pause', label: 'Pause' },
  { id: 'rec', label: 'Rec' },
  { id: 'fastbackward', label: 'Fast backward' },
  { id: 'fastforward', label: 'Fast forward' },
  { id: 'skip', label: 'Skip' },
  { id: 'plus', label: 'Plus' },
  { id: 'minus', label: 'Minus' },
  { id: 'mute', label: 'Mute' },
  { id: 'left', label: 'Left' },
  { id: 'right', label: 'Right' },
  { id: 'up', label: 'Up' },
  { id: 'down', label: 'Down' },
  { id: '0', label: '0' },
  { id: '1', label: '1' },
  { id: '2', label: '2' },
  { id: '3', label: '3' },
  { id: '4', label: '4' },
  { id: '5', label: '5' },
  { id: '6', label: '6' },
  { id: '7', label: '7' },
  { id: '8', label: '8' },
  { id: '9', label: '9' },
];

const APP_ID = 'com.zperx.infrared';
const CLOUD_DOMAIN = 'connect.athom.com';
const USERDATA_DIRECTORY = '/userdata';
const EXPORT_FILE_PREFIX = 'IR Codes ';
const EXPORT_HEADER = ['Name', 'Button', 'Icon', 'Protocol', 'Pronto Hex'];
const IMPORT_COLUMNS = {
  name: ['name', 'remote', 'remote name', 'signal', 'signal name'],
  button: ['button', 'command', 'button name', 'command name'],
  icon: ['icon'],
  protocol: ['protocol'],
  pronto: ['pronto hex', 'pronto', 'prontohex', 'code'],
};

function padNumber(value) {
  return String(value).length < 2 ? '0' + value : String(value);
}

function exportStamp(date) {
  return padNumber(date.getFullYear()) + '-' + padNumber(date.getMonth() + 1) + '-' + padNumber(date.getDate()) +
    ' ' + padNumber(date.getHours()) + '-' + padNumber(date.getMinutes()) + '-' + padNumber(date.getSeconds());
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (
    text.indexOf('"') !== -1 ||
    text.indexOf(',') !== -1 ||
    text.indexOf(';') !== -1 ||
    text.indexOf('\n') !== -1 ||
    text.indexOf('\r') !== -1
  ) {
    return '"' + text.split('"').join('""') + '"';
  }
  return text;
}

function csvText(rows) {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function parseCsv(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let cells = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i < clean.length; i += 1) {
    const character = clean.charAt(i);
    if (quoted) {
      if (character === '"') {
        if (clean.charAt(i + 1) === '"') {
          value += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        value += character;
      }
      continue;
    }
    if (character === '"') {
      quoted = true;
      continue;
    }
    if (character === ',') {
      cells.push(value);
      value = '';
      continue;
    }
    if (character === '\n' || character === '\r') {
      if (character === '\r' && clean.charAt(i + 1) === '\n') {
        i += 1;
      }
      cells.push(value);
      rows.push(cells);
      cells = [];
      value = '';
      continue;
    }
    value += character;
  }
  cells.push(value);
  rows.push(cells);
  return rows.filter((row) => row.some((cell) => String(cell).trim() !== ''));
}

function looksLikeHeader(cells) {
  return (cells || []).some((cell) => {
    const value = String(cell || '').trim().toLowerCase();
    return value === 'name' || value === 'button' || value === 'command' ||
      value === 'icon' || value === 'protocol' || value === 'pronto' || value === 'pronto hex';
  });
}

function columnIndex(header, names, fallback) {
  for (let i = 0; i < names.length; i += 1) {
    const index = header.indexOf(names[i]);
    if (index !== -1) {
      return index;
    }
  }
  return fallback;
}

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

function parseManualCode(data) {
  const source = data || {};
  const format = source.format || 'prontohex';
  const value = source.value || '';
  if (format === 'hex') {
    return CodeFormats.parseHex(value, source.protocol);
  }
  if (format === 'globalcache') {
    return CodeFormats.parseGlobalCache(value);
  }
  if (format === 'broadlink') {
    return CodeFormats.parseBroadlink(value);
  }
  if (format === 'homey') {
    return CodeFormats.parseHomeyFormat(value);
  }
  return CodeFormats.parsePronto(value);
}

function validateSupported(parsed) {
  if (!parsed.protocol) {
    throw new Error('This code could not be matched to a supported IR protocol (NEC, Sony SIRC, Samsung, JVC, Panasonic, RC5, RC6 or generic)');
  }
}

function learnedRecord(event, learnInfo, name, repetitions) {
  if (!event) {
    throw new Error('Press the remote once before using the signal');
  }
  const rawToggle = Manchester.toggleOf(event.protocol, event.payload);
  const observed = learnInfo && Array.isArray(learnInfo.observedToggles)
    ? learnInfo.observedToggles.slice()
    : (rawToggle === null ? [] : [rawToggle]);
  if (rawToggle !== null && observed.length < 2) {
    throw new Error('Press the same remote button again to record its other toggle variant');
  }
  const bits = Manchester.matchBits(event.protocol, event.payload);
  const learned = Pronto.fromLearn(event.protocol, bits);
  const toggleDescriptor = SignalModel.createToggleDescriptor(event.protocol, event.payload, {
    source: 'recorded',
    primary: learnInfo && (learnInfo.referenceToggle === 0 || learnInfo.referenceToggle === 1)
      ? learnInfo.referenceToggle
      : rawToggle,
    observed,
  });
  return SignalModel.createSignalRecord(Object.assign({}, learned, {
    name,
    repetitions,
    toggleDescriptor,
  }));
}

function manualRecord(data, name) {
  const parsed = parseManualCode(data);
  validateSupported(parsed);
  const firstToggle = Manchester.toggleOf(parsed.protocol, parsed.payload);
  let toggleDescriptor = null;
  if (firstToggle !== null) {
    if (data && data.toggleMode === 'second') {
      if (!data.second || !String(data.second.value || '').trim()) {
        throw new Error('Enter the second toggle definition');
      }
      const second = parseManualCode(data.second);
      validateSupported(second);
      if (second.protocol !== parsed.protocol) {
        throw new Error('The second toggle definition uses a different protocol');
      }
      const firstBits = Manchester.matchBits(parsed.protocol, parsed.payload);
      const secondBits = Manchester.matchBits(second.protocol, second.payload);
      if (!Payload.equal(firstBits, secondBits)) {
        throw new Error('The second definition is a different command, not a toggle variant');
      }
      const secondToggle = Manchester.toggleOf(second.protocol, second.payload);
      if (secondToggle === null || secondToggle === firstToggle) {
        throw new Error('The second definition must contain the opposite toggle bit');
      }
      toggleDescriptor = SignalModel.createToggleDescriptor(parsed.protocol, parsed.payload, {
        source: 'manual_pair',
        primary: firstToggle,
        observed: [firstToggle, secondToggle],
      });
    } else if (data && data.toggleMode === 'none') {
      toggleDescriptor = SignalModel.createToggleDescriptor(parsed.protocol, parsed.payload, {
        source: 'manual_pair',
        mode: 'none',
        primary: firstToggle,
        observed: [firstToggle],
      });
    } else {
      toggleDescriptor = SignalModel.createToggleDescriptor(parsed.protocol, parsed.payload, {
        source: 'structure',
        primary: firstToggle,
        observed: [firstToggle],
      });
    }
  }
  return SignalModel.createSignalRecord(Object.assign({}, parsed, {
    name,
    toggleDescriptor,
  }));
}

class IrSignalDriver extends Homey.Driver {
  async onInit() {
    this._iconCache = null;
    this._commandIconQueue = Promise.resolve();
    this._pruneCommandIconRegistry();
    this.log('IR signal driver is running');
  }

  _standardIconPath(iconId) {
    const match = STANDARD_ICONS.filter((item) => item.id === String(iconId))[0];
    if (!match) {
      return null;
    }
    return DRIVER_ASSETS_PREFIX + '/remote_icons/' + match.id + '.svg';
  }

  async _readStandardIcon(iconId) {
    try {
      return await fs.promises.readFile(
        path.join(__dirname, 'assets', 'remote_icons', iconId + '.svg'),
        'utf8'
      );
    } catch (error) {
      this.log('Standard icon ' + iconId + ' was not found');
      return null;
    }
  }

  async _standardIcons() {
    if (this._iconCache) {
      return this._iconCache;
    }
    const result = [];
    for (let i = 0; i < STANDARD_ICONS.length; i += 1) {
      const item = STANDARD_ICONS[i];
      const svg = await this._readStandardIcon(item.id);
      if (svg) {
        result.push({ id: item.id, label: item.label, svg });
      }
    }
    this._iconCache = result;
    return result;
  }

  _liveDevices() {
    const result = [];
    const seen = [];
    const add = (item) => {
      if (!item || typeof item.getData !== 'function') {
        return;
      }
      const data = item.getData();
      const id = data && data.id ? String(data.id) : '';
      if (!id || seen.indexOf(id) !== -1) {
        return;
      }
      seen.push(id);
      result.push(item);
    };
    try {
      const service = this.homey.app && this.homey.app.infrared;
      if (service && typeof service.getDevices === 'function') {
        service.getDevices().forEach(add);
      }
    } catch (error) {
      this.error(error);
    }
    try {
      this.getDevices().forEach(add);
    } catch (error) {
      this.error(error);
    }
    return result;
  }

  _deviceById(id) {
    const wanted = id ? String(id) : '';
    if (!wanted) {
      return null;
    }
    const match = this._liveDevices().filter((item) => {
      const data = item.getData();
      return data && String(data.id) === wanted;
    })[0];
    return match || null;
  }

  _deviceSummaries() {
    const result = [];
    this._liveDevices().forEach((item) => {
      try {
        result.push(this._deviceSummary(item));
      } catch (error) {
        this.error(error);
      }
    });
    return result;
  }

  _sendDefaults() {
    let stored = null;
    try {
      stored = this.homey.settings.get(SEND_DEFAULTS_KEY);
    } catch (error) {
      stored = null;
    }
    const source = stored && typeof stored === 'object' ? stored : {};
    return {
      repetitions: SignalModel.clampRepeat(
        source.repetitions === undefined ? DEFAULT_SEND_REPETITIONS : source.repetitions
      ),
      toggleCount: SignalModel.clampToggleCount(
        source.toggleCount === undefined ? DEFAULT_SEND_TOGGLE_COUNT : source.toggleCount
      ),
    };
  }

  _setSendDefaults(value) {
    const source = value && typeof value === 'object' ? value : {};
    const current = this._sendDefaults();
    const next = {
      repetitions: SignalModel.clampRepeat(
        source.repetitions === undefined ? current.repetitions : source.repetitions
      ),
      toggleCount: SignalModel.clampToggleCount(
        source.toggleCount === undefined ? current.toggleCount : source.toggleCount
      ),
    };
    try {
      this.homey.settings.set(SEND_DEFAULTS_KEY, next);
    } catch (error) {
      this.error(error);
    }
    return next;
  }

  async syncLearnSensitivity() {
    const service = this.homey.app && this.homey.app.infrared;
    if (!service || typeof service.getLearnSensitivity !== 'function') {
      return;
    }
    const value = service.getLearnSensitivity();
    const devices = this.getDevices();
    for (let i = 0; i < devices.length; i += 1) {
      const item = devices[i];
      if (typeof item.applyLearnSensitivity === 'function') {
        await item.applyLearnSensitivity(value);
      }
    }
  }

  _deviceSummary(device) {
    const exported = device.exportSignal();
    const data = device.getData();
    return Object.assign({}, exported, {
      id: data ? String(data.id) : '',
    });
  }

  _standardIconId(iconId) {
    const match = STANDARD_ICONS.filter((item) => item.id === String(iconId))[0];
    return match ? match.id : '';
  }

  _iconIdOf(iconPath) {
    const value = String(iconPath || '');
    if (!value) {
      return '';
    }
    const prefix = DRIVER_ASSETS_PREFIX + '/remote_icons/';
    if (value.indexOf(prefix) === 0) {
      return this._standardIconId(value.slice(prefix.length).replace(/\.svg$/i, ''));
    }
    if (value === STANDARD_ICON || value === DEFAULT_DEVICE_ICON) {
      return 'icon';
    }
    return '';
  }

  _exportRows() {
    const rows = [EXPORT_HEADER.slice()];
    this.getDevices().forEach((device) => {
      const store = device.getStore();
      const isMulti = SignalModel.isMulti(store);
      const deviceIcon = this._iconIdOf(SignalModel.getDeviceIcon(store));
      const deviceName = device.getName();
      SignalModel.getButtons(store).forEach((button) => {
        const record = button.signals[0];
        if (!record || !record.pronto) {
          return;
        }
        rows.push([
          deviceName,
          isMulti ? (button.name || '') : '',
          this._iconIdOf(button.icon) || (isMulti ? '' : deviceIcon),
          Pronto.label(record.protocol),
          record.pronto,
        ]);
      });
    });
    return rows;
  }

  _importGroups(text) {
    const rows = parseCsv(text);
    if (!rows.length) {
      return { groups: [], skipped: 0 };
    }
    const header = looksLikeHeader(rows[0])
      ? rows[0].map((cell) => String(cell || '').trim().toLowerCase())
      : [];
    const body = header.length ? rows.slice(1) : rows;
    const index = {
      name: columnIndex(header, IMPORT_COLUMNS.name, 0),
      button: columnIndex(header, IMPORT_COLUMNS.button, 1),
      icon: columnIndex(header, IMPORT_COLUMNS.icon, 2),
      protocol: columnIndex(header, IMPORT_COLUMNS.protocol, 3),
      pronto: columnIndex(header, IMPORT_COLUMNS.pronto, 4),
    };
    const groups = [];
    let skipped = 0;
    body.forEach((cells) => {
      const name = String(cells[index.name] || '').trim();
      const pronto = String(cells[index.pronto] || '').trim();
      if (!name || !pronto) {
        skipped += 1;
        return;
      }
      let parsed = null;
      try {
        parsed = Pronto.fromPronto(pronto);
      } catch (error) {
        parsed = null;
      }
      if (!parsed || !parsed.protocol) {
        skipped += 1;
        return;
      }
      const buttonName = String(cells[index.button] || '').trim();
      const iconPath = this._standardIconPath(String(cells[index.icon] || '').trim());
      let group = groups.filter((item) => item.name === name)[0];
      if (!group) {
        group = { name, buttons: [] };
        groups.push(group);
      }
      group.buttons.push({
        name: buttonName,
        fromRemote: Boolean(buttonName),
        icon: iconPath,
        record: SignalModel.createSignalRecord(Object.assign({}, parsed, {
          name: buttonName || name,
          repetitions: SignalModel.clampRepeat(undefined),
          rxEnabled: true,
          toggleDescriptor: null,
        })),
      });
    });
    groups.forEach((group) => {
      group.buttons.forEach((item) => {
        if (!item.name) {
          item.name = group.buttons.length > 1 ? 'Signal' : group.name;
        }
      });
    });
    return { groups, skipped };
  }

  _deviceDescriptor(group) {
    const isMulti = group.buttons.length > 1 || group.buttons.some((item) => item.fromRemote);
    const buttons = group.buttons.map((item) => ({
      id: SignalModel.createId(),
      name: item.name,
      icon: item.icon,
      signals: [item.record],
    }));
    const remoteIcon = isMulti ? STANDARD_REMOTE_ICON : (buttons[0].icon || STANDARD_ICON);
    const store = SignalModel.buildStore(buttons, remoteIcon, null, null, isMulti);
    const capabilities = isMulti ? [] : ['button'];
    const capabilitiesOptions = {};
    if (isMulti) {
      store.buttons.forEach((button) => {
        const capability = ButtonCapabilities.capabilityFor(button);
        if (!capability) {
          return;
        }
        capabilities.push(capability);
        capabilitiesOptions[capability] = {
          title: { en: button.name || 'Command' },
        };
      });
    }
    return {
      name: group.name,
      data: { id: SignalModel.createId() },
      icon: toDeviceIcon(store.remoteIcon),
      capabilities,
      capabilitiesOptions,
      store,
      settings: {
        default_repetitions: store.defaultRepetitions,
        learn_sensitivity: this.homey.app.infrared.getLearnSensitivity(),
      },
    };
  }

  _recordSummary(record) {
    if (!record) {
      return null;
    }
    return {
      protocol: record.protocol || 'unknown',
      label: Pronto.label(record.protocol),
      payload: Payload.toString(record.payload),
      pronto: record.pronto || '',
      carrier: record.carrier || 38000,
      timings: Array.isArray(record.timings) ? record.timings.slice() : [],
      detail: Manchester.describe(record.protocol, record.payload),
      toggle: record.toggleDescriptor ? record.toggleDescriptor.primary : null,
      toggleMode: record.toggleDescriptor ? (record.toggleDescriptor.mode || 'bit') : null,
      toggleable: SignalModel.isToggleRecord(record),
      toggleDescriptor: record.toggleDescriptor || null,
      repetitions: record.repetitions,
      rxSupported: Boolean(record.rxSupported),
    };
  }

  _svgText(svg) {
    const text = String(svg);
    if (text.indexOf('<svg') === -1) {
      throw new Error('The selected file is not a valid SVG');
    }
    if (text.length > MAX_SVG_LENGTH) {
      throw new Error('The SVG file is too large');
    }
    return text;
  }

  async _saveIcon(svg) {
    const text = this._svgText(svg);
    const id = SignalModel.createId();
    const relative = 'icons/' + id + '.svg';
    const absolute = path.join('/userdata', relative);
    await fs.promises.mkdir(path.dirname(absolute), { recursive: true });
    await fs.promises.writeFile(absolute, text, 'utf8');
    return '/userdata/' + relative;
  }

  _commandIconRegistry() {
    let stored = null;
    try {
      stored = this.homey.settings.get(COMMAND_ICON_REGISTRY_KEY);
    } catch (error) {
      stored = null;
    }
    const icons = stored && stored.icons && typeof stored.icons === 'object'
      ? Object.assign({}, stored.icons)
      : {};
    return { version: 1, icons };
  }

  _deviceCommandIconSlots() {
    const used = new Set();
    let devices = [];
    try {
      devices = this.getDevices();
    } catch (error) {
      devices = [];
    }
    devices.forEach((device) => {
      SignalModel.getButtons(device.getStore()).forEach((button) => {
        const slot = ButtonCapabilities.customSlotOf(button.icon);
        if (slot !== null) {
          used.add(slot);
        }
      });
    });
    return used;
  }

  _pruneCommandIconRegistry() {
    const registry = this._commandIconRegistry();
    const used = this._deviceCommandIconSlots();
    let changed = false;
    Object.keys(registry.icons).forEach((hash) => {
      if (!used.has(Number(registry.icons[hash]))) {
        delete registry.icons[hash];
        changed = true;
      }
    });
    if (changed) {
      this.homey.settings.set(COMMAND_ICON_REGISTRY_KEY, registry);
    }
  }

  _usedCommandIconSlots(registry) {
    const used = this._deviceCommandIconSlots();
    Object.keys(registry.icons).forEach((hash) => {
      const slot = Number(registry.icons[hash]);
      if (Number.isInteger(slot) && slot >= 1 && slot <= ButtonCapabilities.CUSTOM_ICON_COUNT) {
        used.add(slot);
      }
    });
    return used;
  }

  async _saveCommandIconNow(svg) {
    const text = this._svgText(svg);
    const hash = crypto.createHash('sha256').update(text).digest('hex');
    const registry = this._commandIconRegistry();
    let slot = Number(registry.icons[hash]);
    let assigned = false;
    if (!Number.isInteger(slot) || slot < 1 || slot > ButtonCapabilities.CUSTOM_ICON_COUNT) {
      const used = this._usedCommandIconSlots(registry);
      slot = null;
      for (let candidate = 1; candidate <= ButtonCapabilities.CUSTOM_ICON_COUNT; candidate += 1) {
        if (!used.has(candidate)) {
          slot = candidate;
          break;
        }
      }
      if (slot === null) {
        throw new Error('The custom command icon limit has been reached');
      }
      registry.icons[hash] = slot;
      assigned = true;
      this.homey.settings.set(COMMAND_ICON_REGISTRY_KEY, registry);
    }
    const iconPath = ButtonCapabilities.customIconPath(slot);
    try {
      await fs.promises.mkdir(ButtonCapabilities.CUSTOM_ICON_DIRECTORY, { recursive: true });
      await fs.promises.writeFile(iconPath, text, 'utf8');
    } catch (error) {
      if (assigned) {
        delete registry.icons[hash];
        this.homey.settings.set(COMMAND_ICON_REGISTRY_KEY, registry);
      }
      throw error;
    }
    return iconPath;
  }

  saveCommandIcon(svg) {
    const queue = this._commandIconQueue || Promise.resolve();
    const operation = queue.then(() => this._saveCommandIconNow(svg));
    this._commandIconQueue = operation.catch(() => {});
    return operation;
  }

  async onPair(session) {
    const state = {
      scope: null,
      currentMethod: null,
      buttons: [],
      pending: null,
      lastLearn: null,
      lastLearnInfo: null,
      name: 'IR signal',
      icon: STANDARD_ICON,
      remoteIcon: null,
      onCommandId: null,
      offCommandId: null,
    };

    const onLearnProgress = (data) => {
      const learnState = service.getLearnState();
      if (learnState && learnState.referenceEvent) {
        state.lastLearn = learnState.referenceEvent;
      }
      state.lastLearnInfo = data;
      session.emit('learn_progress', data).catch(() => {});
    };
    const onLearnTimeout = () => {
      session.emit('learn_timeout').catch(() => {});
    };
    const onWatchProgress = (data) => {
      session.emit('watch_progress', data).catch(() => {});
    };
    const service = this.homey.app.infrared;
    service.on('learn_progress', onLearnProgress);
    service.on('learn_timeout', onLearnTimeout);
    service.on('watch_progress', onWatchProgress);

    session.setHandler('disconnect', async () => {
      service.removeListener('learn_progress', onLearnProgress);
      service.removeListener('learn_timeout', onLearnTimeout);
      service.removeListener('watch_progress', onWatchProgress);
      service.stopLearn();
    });

    session.setHandler('showView', async (viewId) => {
      if (viewId !== 'learn') {
        service.stopLearn();
      }
    });

    session.setHandler('set_method', async (method) => {
      state.currentMethod = method === 'record' ? 'record' : 'manual';
      if (state.currentMethod === 'record' && !service.isReceiverReady()) {
        throw new Error('The Homey IR receiver is not available on this Homey');
      }
      if (state.scope === null) {
        return 'scope';
      }
      return state.currentMethod === 'record' ? 'learn' : 'pronto';
    });

    session.setHandler('set_scope', async (scope) => {
      state.scope = scope === 'multi' ? 'multi' : 'single';
      if (state.currentMethod === 'record') {
        return 'learn';
      }
      return 'pronto';
    });

    session.setHandler('get_scope', async () => {
      return state.scope === 'multi' ? 'multi' : 'single';
    });

    session.setHandler('check_receiver', async () => {
      if (!service.isReceiverReady()) {
        throw new Error('The Homey IR receiver is not available on this Homey');
      }
      return true;
    });

    session.setHandler('get_learn_filter', async () => {
      return {
        available: service.familyOptions(),
        families: service.getLearnFamilies(),
      };
    });

    session.setHandler('set_learn_filter', async (data) => {
      const families = data && Array.isArray(data.families) ? data.families : data;
      return service.setLearnFamilies(families);
    });

    session.setHandler('start_learn', async (data) => {
      if (!service.isReceiverReady()) {
        throw new Error('The Homey IR receiver is not available on this Homey');
      }
      state.lastLearn = null;
      state.lastLearnInfo = null;
      const families = data && Array.isArray(data.families) ? data.families : null;
      return service.startLearn(families ? { families } : null);
    });

    session.setHandler('stop_learn', async () => {
      service.stopLearn();
      return true;
    });

    session.setHandler('get_send_defaults', async () => {
      return this._sendDefaults();
    });

    session.setHandler('set_send_defaults', async (data) => {
      return this._setSendDefaults(data);
    });

    session.setHandler('send_learned', async (data) => {
      const learnState = service.getLearnState();
      const event = (learnState && learnState.referenceEvent) || state.lastLearn;
      const info = learnState ? {
        referenceToggle: learnState.referenceToggle,
        observedToggles: learnState.toggleValues,
      } : state.lastLearnInfo;
      const defaults = this._sendDefaults();
      const record = learnedRecord(event, info, state.name, defaults.repetitions);
      return service.transmit(record, {
        repetitions: data && data.repetitions !== undefined ? data.repetitions : defaults.repetitions,
        toggleCount: data && data.toggleCount !== undefined ? data.toggleCount : defaults.toggleCount,
      });
    });

    session.setHandler('accept_learn', async () => {
      const learnState = service.getLearnState();
      const event = (learnState && learnState.referenceEvent) || state.lastLearn;
      const info = learnState ? {
        referenceToggle: learnState.referenceToggle,
        observedToggles: learnState.toggleValues,
      } : state.lastLearnInfo;
      state.pending = learnedRecord(event, info, state.name, this._sendDefaults().repetitions);
      state.lastLearn = null;
      state.lastLearnInfo = null;
      service.stopLearn();
      return state.scope === 'multi' ? 'button' : 'icon';
    });

    session.setHandler('set_pronto', async (data) => {
      state.pending = null;
      state.pending = manualRecord(data, state.name);
      return this._recordSummary(state.pending);
    });

    session.setHandler('watch', async () => {
      if (!service.isReceiverReady()) {
        throw new Error('The Homey IR receiver is not available on this Homey');
      }
      if (!state.pending) {
        throw new Error('No IR signal is stored yet');
      }
      return service.watch([state.pending], { timeout: 20000 });
    });

    session.setHandler('send_test', async (data) => {
      if (!state.pending) {
        throw new Error('No IR signal is stored yet');
      }
      return service.transmit(state.pending, {
        repetitions: data && data.repetitions,
        toggleCount: data && data.toggleCount,
      });
    });

    session.setHandler('manual_done', async () => {
      if (!state.pending) {
        throw new Error('No IR signal is stored yet');
      }
      return state.scope === 'multi' ? 'button' : 'icon';
    });

    session.setHandler('get_standard_icons', async () => {
      return this._standardIcons();
    });

    session.setHandler('set_button', async (data) => {
      if (!state.pending) {
        throw new Error('No IR signal is stored yet');
      }
      const name = (data && data.name && String(data.name).trim()) || 'Signal';
      let icon = null;
      if (data && data.svg) {
        icon = await this.saveCommandIcon(data.svg);
      } else if (data && data.iconId) {
        icon = this._standardIconPath(data.iconId);
      }
      state.buttons.push({
        id: SignalModel.createId(),
        name,
        icon,
        signals: [state.pending],
      });
      state.pending = null;
      return 'more';
    });

    session.setHandler('set_more', async (add) => {
      if (add) {
        return 'method';
      }
      if (!state.buttons.length) {
        throw new Error('Add at least one command');
      }
      return 'onoff';
    });

    session.setHandler('get_commands', async () => {
      return state.buttons.map((button) => ({ id: button.id, name: button.name }));
    });

    session.setHandler('set_onoff', async (data) => {
      const commandIds = state.buttons.map((button) => button.id);
      const onCommandId = data && data.onCommandId ? String(data.onCommandId) : null;
      const offCommandId = data && data.offCommandId ? String(data.offCommandId) : null;
      state.onCommandId = commandIds.indexOf(onCommandId) === -1 ? null : onCommandId;
      state.offCommandId = commandIds.indexOf(offCommandId) === -1 ? null : offCommandId;
      return 'icon';
    });

    session.setHandler('set_identity', async (data) => {
      const name = (data && data.name && String(data.name).trim()) || 'IR signal';
      state.name = name;
      if (data && data.svg) {
        state.icon = await this._saveIcon(data.svg);
      } else if (data && data.iconId && this._standardIconPath(data.iconId)) {
        state.icon = this._standardIconPath(data.iconId);
      } else {
        state.icon = state.scope === 'multi' ? STANDARD_REMOTE_ICON : STANDARD_ICON;
      }
      state.remoteIcon = state.icon;
      if (state.scope === 'single') {
        if (!state.pending) {
          throw new Error('No IR signal is stored yet');
        }
        state.buttons = [
          {
            id: SignalModel.createId(),
            name: state.name,
            icon: state.icon,
            signals: [state.pending],
          },
        ];
      }
      return 'list_devices';
    });

    session.setHandler('list_devices', async () => {
      if (!state.buttons.length) {
        throw new Error('No IR command is stored yet');
      }
      const isMulti = state.scope === 'multi';
      const store = SignalModel.buildStore(
        state.buttons,
        state.remoteIcon,
        state.onCommandId,
        state.offCommandId,
        isMulti
      );
      const storedIcon = store.remoteIcon
        || (store.buttons[0] && store.buttons[0].icon)
        || (isMulti ? STANDARD_REMOTE_ICON : STANDARD_ICON);
      const hasOnOff = Boolean(store.onCommandId || store.offCommandId);
      const capabilities = isMulti ? [] : ['button'];
      const capabilitiesOptions = {};
      if (isMulti && hasOnOff) {
        capabilities.push('onoff');
      }
      if (isMulti) {
        store.buttons.forEach((button) => {
          const capability = ButtonCapabilities.capabilityFor(button);
          if (!capability) {
            return;
          }
          capabilities.push(capability);
          capabilitiesOptions[capability] = {
            title: { en: button.name || 'Command' },
          };
        });
      }
      return [
        {
          name: state.name,
          data: {
            id: SignalModel.createId(),
          },
          icon: toDeviceIcon(storedIcon),
          capabilities,
          capabilitiesOptions,
          store,
          settings: {
            default_repetitions: store.defaultRepetitions,
            learn_sensitivity: service.getLearnSensitivity(),
          },
        },
      ];
    });
  }

  async onRepair(session, device) {
    session.setHandler('disconnect', async () => {});

    session.setHandler('get_all', async () => {
      const data = device.getData();
      return {
        currentId: data ? String(data.id) : '',
        devices: this._deviceSummaries(),
      };
    });

    session.setHandler('get_standard_icons', async () => {
      return this._standardIcons();
    });

    session.setHandler('save_device', async (data) => {
      const target = this._deviceById(data && data.id) || device;
      if (!target) {
        throw new Error('This IR device is no longer available');
      }
      await target.updateFromRepair(data);
      return this._deviceSummary(target);
    });

    session.setHandler('send_test', async (data) => {
      const target = this._deviceById(data && data.deviceId) || device;
      if (!target) {
        throw new Error('This IR device is no longer available');
      }
      return target.sendStored({
        buttonId: data && data.buttonId,
        repetitions: data && data.repetitions,
        toggleCount: data && data.toggleCount,
      });
    });

    session.setHandler('export_codes', async () => {
      const rows = this._exportRows();
      if (rows.length <= 1) {
        throw new Error('There are no IR codes to export yet');
      }
      const fileName = EXPORT_FILE_PREFIX + exportStamp(new Date()) + '.csv';
      const text = csvText(rows);
      await fs.promises.mkdir(USERDATA_DIRECTORY, { recursive: true });
      await fs.promises.writeFile(path.join(USERDATA_DIRECTORY, fileName), text, 'utf8');
      let url = '';
      try {
        const homeyId = await this.homey.cloud.getHomeyId();
        const appId = (this.homey.manifest && this.homey.manifest.id) || APP_ID;
        if (homeyId) {
          url = 'https://' + homeyId + '.' + CLOUD_DOMAIN + '/app/' + appId + '/userdata/' +
            encodeURIComponent(fileName);
        }
      } catch (error) {
        this.log('The Homey cloud address could not be resolved, the file is offered as a direct download');
      }
      return {
        name: fileName,
        url,
        csv: text,
        count: rows.length - 1,
      };
    });

    session.setHandler('import_codes', async (data) => {
      const text = data && data.csv ? String(data.csv) : '';
      const parsed = this._importGroups(text);
      if (!parsed.groups.length) {
        throw new Error('No IR codes were found in this file');
      }
      const devices = this.getDevices();
      const created = [];
      let updated = 0;
      let commands = 0;
      for (let i = 0; i < parsed.groups.length; i += 1) {
        const group = parsed.groups[i];
        const existing = devices.filter((item) => item.getName() === group.name)[0] || null;
        commands += group.buttons.length;
        if (!existing) {
          created.push(this._deviceDescriptor(group));
          continue;
        }
        const existingStore = existing.getStore();
        await existing.updateFromRepair({
          name: group.name,
          defaultRepetitions: SignalModel.getDefaultRepetitions(existingStore),
          buttons: group.buttons.map((item) => ({
            id: SignalModel.createId(),
            name: item.name,
            pronto: item.record.pronto,
            icon: item.icon,
            clearIcon: !item.icon,
            repetitionsOverride: null,
            listen: true,
            toggleDescriptor: null,
          })),
          keepRemoteIcon: true,
          hasOnOff: SignalModel.isMulti(existingStore),
        });
        updated += 1;
      }
      return {
        created,
        updated,
        commands,
        skipped: parsed.skipped,
      };
    });
  }
}

module.exports = IrSignalDriver;
