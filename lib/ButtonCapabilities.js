'use strict';

const CAPABILITY_PREFIX = 'ir_';
const DEFAULT_ICON = 'icon';
const CUSTOM_ICON_COUNT = 80;
const CUSTOM_ICON_DIRECTORY = '/userdata/command_icons';

const ICONS = [
  { id: 'icon', capability: 'ir_icon', title: 'Command', file: 'icon.svg' },
  { id: 'power', capability: 'ir_power', title: 'Power', file: 'power.svg' },
  { id: 'home', capability: 'ir_home', title: 'Home', file: 'home.svg' },
  { id: 'OK', capability: 'ir_ok', title: 'OK', file: 'OK.svg' },
  { id: 'TV', capability: 'ir_tv', title: 'TV', file: 'TV.svg' },
  { id: 'aux2', capability: 'ir_aux', title: 'AUX', file: 'aux2.svg' },
  { id: 'menu', capability: 'ir_menu', title: 'Menu', file: 'menu.svg' },
  { id: 'return', capability: 'ir_return', title: 'Back', file: 'return.svg' },
  { id: 'play', capability: 'ir_play', title: 'Play', file: 'play.svg' },
  { id: 'stop', capability: 'ir_stop', title: 'Stop', file: 'stop.svg' },
  { id: 'pause', capability: 'ir_pause', title: 'Pause', file: 'pause.svg' },
  { id: 'rec', capability: 'ir_rec', title: 'Record', file: 'rec.svg' },
  { id: 'fastbackward', capability: 'ir_fastbackward', title: 'Rewind', file: 'fastbackward.svg' },
  { id: 'fastforward', capability: 'ir_fastforward', title: 'Forward', file: 'fastforward.svg' },
  { id: 'skip', capability: 'ir_skip', title: 'Skip', file: 'skip.svg' },
  { id: 'plus', capability: 'ir_plus', title: 'Plus', file: 'plus.svg' },
  { id: 'minus', capability: 'ir_minus', title: 'Minus', file: 'minus.svg' },
  { id: 'mute', capability: 'ir_mute', title: 'Mute', file: 'mute.svg' },
  { id: 'left', capability: 'ir_left', title: 'Left', file: 'left.svg' },
  { id: 'right', capability: 'ir_right', title: 'Right', file: 'right.svg' },
  { id: 'up', capability: 'ir_up', title: 'Up', file: 'up.svg' },
  { id: 'down', capability: 'ir_down', title: 'Down', file: 'down.svg' },
  { id: '0', capability: 'ir_0', title: '0', file: '0.svg' },
  { id: '1', capability: 'ir_1', title: '1', file: '1.svg' },
  { id: '2', capability: 'ir_2', title: '2', file: '2.svg' },
  { id: '3', capability: 'ir_3', title: '3', file: '3.svg' },
  { id: '4', capability: 'ir_4', title: '4', file: '4.svg' },
  { id: '5', capability: 'ir_5', title: '5', file: '5.svg' },
  { id: '6', capability: 'ir_6', title: '6', file: '6.svg' },
  { id: '7', capability: 'ir_7', title: '7', file: '7.svg' },
  { id: '8', capability: 'ir_8', title: '8', file: '8.svg' },
  { id: '9', capability: 'ir_9', title: '9', file: '9.svg' },
];

function customIconPath(slot) {
  const number = Number(slot);
  if (!Number.isInteger(number) || number < 1 || number > CUSTOM_ICON_COUNT) {
    return null;
  }
  return CUSTOM_ICON_DIRECTORY + '/custom_' + number + '.svg';
}

function customSlotOf(iconPath) {
  const match = /^\/userdata\/command_icons\/custom_(\d+)\.svg$/i.exec(String(iconPath || ''));
  if (!match) {
    return null;
  }
  const slot = parseInt(match[1], 10);
  return slot >= 1 && slot <= CUSTOM_ICON_COUNT ? slot : null;
}

function customCapability(slot) {
  const path = customIconPath(slot);
  return path ? 'ir_custom_' + Number(slot) : null;
}

function iconIdFromPath(iconPath) {
  if (!iconPath) {
    return DEFAULT_ICON;
  }
  const value = String(iconPath);
  const parts = value.split('/');
  const file = parts[parts.length - 1] || '';
  if (value.indexOf('/remote_icons/') === -1) {
    return DEFAULT_ICON;
  }
  return file.replace(/\.svg$/i, '') || DEFAULT_ICON;
}

function baseCapabilityFor(iconPath) {
  const customSlot = customSlotOf(iconPath);
  if (customSlot !== null) {
    return customCapability(customSlot);
  }
  const iconId = iconIdFromPath(iconPath);
  const match = ICONS.filter((item) => item.id === iconId)[0];
  return match ? match.capability : 'ir_icon';
}

function capabilityFor(button) {
  if (!button || !button.id) {
    return null;
  }
  return baseCapabilityFor(button.icon) + '.' + String(button.id);
}

function fallbackCapabilityFor(button) {
  if (!button || !button.id) {
    return null;
  }
  return 'button.' + String(button.id);
}

function isButtonCapability(capabilityId) {
  const value = String(capabilityId || '');
  if (value.indexOf('.') <= 0) {
    return false;
  }
  return value.indexOf(CAPABILITY_PREFIX) === 0 || value.indexOf('button.') === 0;
}

function buttonIdOf(capabilityId) {
  const value = String(capabilityId || '');
  const index = value.indexOf('.');
  return index === -1 ? null : value.slice(index + 1);
}

function manifestDefinition(title, icon) {
  return {
    type: 'boolean',
    title: { en: title },
    getable: false,
    setable: true,
    uiComponent: 'button',
    icon,
  };
}

function manifestCapabilities() {
  const result = {};
  ICONS.forEach((item) => {
    result[item.capability] = manifestDefinition(
      item.title,
      '/assets/remote_icons/' + item.file
    );
  });
  for (let slot = 1; slot <= CUSTOM_ICON_COUNT; slot += 1) {
    result[customCapability(slot)] = manifestDefinition('Command', customIconPath(slot));
  }
  return result;
}

module.exports = {
  ICONS,
  CUSTOM_ICON_COUNT,
  CUSTOM_ICON_DIRECTORY,
  customIconPath,
  customSlotOf,
  customCapability,
  iconIdFromPath,
  baseCapabilityFor,
  capabilityFor,
  fallbackCapabilityFor,
  isButtonCapability,
  buttonIdOf,
  manifestCapabilities,
};
