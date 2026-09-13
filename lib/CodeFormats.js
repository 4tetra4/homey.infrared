'use strict';

const Payload = require('./Payload');
const Pronto = require('./Pronto');
const Manchester = require('./Manchester');

function fromTimings(timings, carrier) {
  const identified = Pronto.identifyTimings(timings);
  const protocol = identified.protocol;
  const payload = identified.payload;
  const freq = carrier || (protocol ? Pronto.PROTOCOL_META[protocol].carrier : 38000);
  const pronto = Pronto.stringifyPronto(freq, timings);
  return {
    type: 'prontohex',
    pronto,
    carrier: freq,
    timings,
    protocol,
    payload: Payload.normalize(payload),
    rxSupported: Boolean(protocol && payload && payload.length),
  };
}

function parsePronto(input) {
  return Pronto.fromPronto(input);
}

function expectedBitsText(protocol, meta) {
  if (Manchester.isProtocol(protocol)) {
    return Manchester.lengthsOf(protocol).join(' or ');
  }
  if (meta.minLength === meta.maxLength) {
    return String(meta.minLength);
  }
  return meta.minLength + ' to ' + meta.maxLength;
}

function parseHex(input, protocol) {
  const meta = Pronto.PROTOCOL_META[protocol];
  if (!meta) {
    throw new Error('Select a protocol for the HEX code.');
  }
  const clean = String(input || '')
    .trim()
    .replace(/^0x/i, '')
    .replace(/\s+/g, '');
  if (!clean || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error('The HEX code is not valid hexadecimal.');
  }
  let bits = [];
  for (let i = 0; i < clean.length; i += 1) {
    const nibble = parseInt(clean[i], 16);
    for (let b = 3; b >= 0; b -= 1) {
      bits.push((nibble >> b) & 1);
    }
  }
  if (protocol === 'rc6_mode6a' && (bits.length === 24 || bits.length === 32)) {
    bits = [1, 1, 0, 0].concat(bits);
  }
  if (meta.minLength === meta.maxLength) {
    while (bits.length > meta.maxLength && bits[0] === 0) {
      bits.shift();
    }
    while (bits.length < meta.minLength) {
      bits.unshift(0);
    }
  }
  if (bits.length < meta.minLength || bits.length > meta.maxLength) {
    throw new Error(
      'The HEX code has ' + bits.length + ' bits. ' + meta.label + ' expects '
      + expectedBitsText(protocol, meta) + ' bits.'
    );
  }
  if (Manchester.isProtocol(protocol)) {
    const problem = Manchester.structuralError(protocol, bits);
    if (problem) {
      throw new Error(problem + '.');
    }
  }
  const built = Pronto.timingsFromPayload(protocol, bits);
  return {
    type: 'prontohex',
    pronto: Pronto.stringifyPronto(built.carrier, built.timings),
    carrier: built.carrier,
    timings: built.timings,
    protocol,
    payload: bits,
    rxSupported: true,
  };
}

function parseGlobalCache(input) {
  const fields = String(input || '')
    .trim()
    .replace(/^sendir,?/i, '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  if (fields.length < 7) {
    throw new Error('The Global Caché code is too short.');
  }
  const carrier = parseInt(fields[2], 10);
  if (!carrier || carrier < 30000 || carrier > 45000) {
    throw new Error('The Global Caché carrier is outside the Homey IR range of 30000 to 45000 Hz.');
  }
  const values = fields.slice(5).map((part) => Number(part));
  if (values.some((value) => !Number.isFinite(value) || value <= 0)) {
    throw new Error('The Global Caché code contains invalid timing values.');
  }
  const timings = values.map((value) => Math.max(1, Math.round((value / carrier) * 1000000)));
  return fromTimings(timings, carrier);
}

function broadlinkBytes(input) {
  const clean = String(input || '').trim().replace(/\s+/g, '');
  if (!clean) {
    throw new Error('Paste a Broadlink code.');
  }
  if (/^[0-9a-fA-F]+$/.test(clean) && clean.length % 2 === 0) {
    const bytes = [];
    for (let i = 0; i < clean.length; i += 2) {
      bytes.push(parseInt(clean.slice(i, i + 2), 16));
    }
    return bytes;
  }
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    const buffer = Buffer.from(clean, 'base64');
    const bytes = [];
    for (let i = 0; i < buffer.length; i += 1) {
      bytes.push(buffer[i]);
    }
    return bytes;
  }
  throw new Error('The Broadlink code is not valid hex or base64.');
}

function parseBroadlink(input) {
  const bytes = broadlinkBytes(input);
  if (bytes.length < 6 || bytes[0] !== 0x26) {
    throw new Error('The Broadlink code is not a valid IR packet (expected a 0x26 header).');
  }
  const payloadLength = bytes[2] | (bytes[3] << 8);
  const end = Math.min(bytes.length, 4 + payloadLength);
  const values = [];
  let i = 4;
  while (i < end) {
    const byte = bytes[i];
    if (byte === 0) {
      if (i + 2 >= end) {
        break;
      }
      values.push((bytes[i + 1] << 8) | bytes[i + 2]);
      i += 3;
    } else {
      values.push(byte);
      i += 1;
    }
  }
  if (values.length >= 2 && values[values.length - 2] === 13 && values[values.length - 1] === 5) {
    values.pop();
    values.pop();
  }
  if (values.length < 4) {
    throw new Error('The Broadlink code has no usable timings.');
  }
  const timings = values.map((value) => Math.max(1, Math.round((value * 8192) / 269)));
  return fromTimings(timings, null);
}

function parseHomeyFormat(input) {
  let spec = input;
  if (typeof input === 'string') {
    try {
      spec = JSON.parse(input);
    } catch (error) {
      throw new Error('The Homey format code is not valid JSON.');
    }
  }
  if (!spec || typeof spec !== 'object') {
    throw new Error('The Homey format code is empty.');
  }
  const carrier = Number(spec.carrier);
  if (!carrier || carrier < 30000 || carrier > 45000) {
    throw new Error('The Homey format carrier is outside the 30000 to 45000 Hz range.');
  }
  const sof = spec.sof;
  const words = spec.words;
  const eof = spec.eof;
  if (!Array.isArray(sof) || sof.length < 2) {
    throw new Error('The Homey format start of frame needs an on and an off value.');
  }
  if (
    !Array.isArray(words) ||
    words.length < 2 ||
    !Array.isArray(words[0]) ||
    !Array.isArray(words[1]) ||
    words[0].length < 2 ||
    words[1].length < 2
  ) {
    throw new Error('The Homey format bit words need on and off values for both 0 and 1.');
  }
  let bits = spec.prefixData;
  if (typeof bits === 'string') {
    bits = String(bits)
      .replace(/,/g, '')
      .replace(/\s+/g, '')
      .split('')
      .map((part) => Number(part));
  }
  if (!Array.isArray(bits) || bits.length < 4 || bits.some((bit) => bit !== 0 && bit !== 1)) {
    throw new Error('The Homey format data must be a list of 0 and 1 bits.');
  }
  const timings = [];
  timings.push(Number(sof[0]), Number(sof[1]));
  bits.forEach((bit) => {
    const word = bit ? words[1] : words[0];
    timings.push(Number(word[0]), Number(word[1]));
  });
  if (Array.isArray(eof) && eof.length) {
    eof.forEach((value) => timings.push(Number(value)));
  }
  if (timings.some((value) => !Number.isFinite(value) || value <= 0)) {
    throw new Error('The Homey format contains an invalid timing value.');
  }
  return fromTimings(timings, carrier);
}

module.exports = {
  parsePronto,
  parseHex,
  parseGlobalCache,
  parseBroadlink,
  parseHomeyFormat,
  fromTimings,
};
