'use strict';

const Homey = require('homey');
const InfraredService = require('./lib/InfraredService');

class InfraredApp extends Homey.App {
  async onInit() {
    this.infrared = new InfraredService(this);
    await this.infrared.init();
  }
}

module.exports = InfraredApp;
