import { t as tr } from '../../../i18n/src/index.mjs';
import { terminalStatuses as ended } from '../../../shared/src/task-status.mjs';
import { availablePhones } from '../routing.mjs';
import { endpoint, findWirelessPhone, isWirelessSerial } from '../wireless.mjs';

export const methods = [
  'device.refresh',
  'device.discoverWireless',
  'device.qr.start',
  'device.qr.retry',
  'device.qr.cancel',
  'device.check',
  'device.select',
  'device.focus',
  'device.unlock.save',
  'device.availability',
  'device.toggle',
  'device.control',
  'device.preview.open',
  'device.stopControl',
  'device.sleep',
  'device.wake',
  'device.pair',
  'device.connect',
  'device.disconnect',
  'device.alias',
];

export async function handle(host, method, args) {
  switch (method) {
    case 'device.refresh':
      return host.refreshDevices();
    case 'device.discoverWireless':
      return host.device.discoverWireless();
    case 'device.qr.start':
      if (args.id !== undefined && (typeof args.id !== 'string' || !/^[\da-f-]{36}$/i.test(args.id)))
        throw Error(tr('common.invalidAction'));
      return host.wireless.start(args.id);
    case 'device.qr.retry':
      return host.wireless.retry(args.id);
    case 'device.qr.cancel':
      host.wireless.cancel('canceled', args.id);
      return host.wireless.publicState();
    case 'device.check':
      if (!host.devices.some((d) => d.serial === args.serial && d.state === 'device'))
        throw new Error(tr('host.phoneDisconnectedUnauthorized'));
      return host.device.inspect(args.serial);
    case 'device.select':
      return host.selectDevice(args.serial);
    case 'device.focus': {
      host.requireConnectedPhone(args.serial);
      if (
        host.activeTask &&
        !(host.activeTask.devices?.deviceIds || [host.activeTask.serial]).includes(args.serial)
      )
        throw new Error(tr('host.phoneAssignedActive'));
      host.state.serial = args.serial;
      const status = await host.device.status(args.serial).catch(() => ({}));
      if (host.state.serial === args.serial) host.deviceStatus = status;
      host.changed();
      return host.snapshot();
    }
    case 'device.unlock.save': {
      if (!host.devices.some((device) => device.serial === args.serial && device.state === 'device'))
        throw Error(tr('common.connectAuthorizePhone'));
      await host.unlocks.save(args);
      if (args.mode === 'automatic') await host.resumePhoneUnlock(args.serial).catch(() => {});
      return host.unlocks.snapshot();
    }
    case 'device.availability': {
      if (host.state.tasks.some((t) => !ended.has(t.status) && t.devices?.deviceIds?.includes(args.serial)))
        throw new Error(tr('host.phoneRunningTask'));
      const excluded = new Set(host.state.settings.excludedDevices || []);
      args.excluded ? excluded.add(args.serial) : excluded.delete(args.serial);
      host.state.settings.excludedDevices = [...excluded];
      await host.persist();
      await host.refreshDevices();
      host.changed();
      return host.snapshot();
    }
    case 'device.toggle': {
      if (host.state.tasks.some((t) => !ended.has(t.status))) throw new Error(tr('host.phoneBindingsCannot'));
      const serial = args.serial;
      if (!host.devices.some((d) => d.serial === serial && d.state === 'device'))
        throw new Error(tr('host.phoneOffline'));
      const ids = host.state.selectedDevices;
      host.state.selectedDevices = ids.includes(serial) ? ids.filter((s) => s !== serial) : [...ids, serial];
      if (!host.state.selectedDevices.includes(host.state.serial)) {
        host.state.serial = host.state.selectedDevices[0] || null;
        host.deviceStatus = host.state.serial
          ? await host.device.status(host.state.serial).catch(() => ({}))
          : {};
      }
      await host.persist();
      host.changed();
      return host.snapshot();
    }
    case 'device.control':
      host.deviceStatus = await host.device.startControl(host.state.serial);
      host.changed();
      return host.snapshot();
    case 'device.preview.open':
      if (host.closing) throw new Error(tr('host.appClosing'));
      await host.device.openPreview(host.requireConnectedPhone(args.serial));
      return true;
    case 'device.stopControl':
      if (host.activeTask) throw new Error(tr('host.stopCurrentTask'));
      await host.device.stopControl();
      return host.refreshDevices();
    case 'device.sleep': {
      const serial = host.requireConnectedPhone(args.serial || host.state.serial);
      const status = await host.mirror.turnScreenOff(serial);
      clearTimeout(host.wakeTimer);
      if (host.state.serial === serial) host.deviceStatus = status;
      host.changed();
      return host.snapshot();
    }
    case 'device.wake': {
      if (!host.manual) throw new Error(tr('host.takeControlPhone'));
      const serial = host.requireConnectedPhone(args.serial || host.state.serial);
      if (serial !== host.state.serial) throw new Error(tr('common.phoneOrientationChanged'));
      await host.device.shell(['cmd', 'display', 'power-reset', '0'], { serial });
      clearTimeout(host.wakeTimer);
      host.wakeTimer = setTimeout(() => host.mirror.turnScreenOff(serial).catch(() => {}), 30000);
      return { seconds: 30 };
    }
    case 'device.pair':
      return host.device.pair(args);
    case 'device.connect': {
      await host.device.connect(args);
      const devices = await host.refreshDevices();
      if (args.confirmTarget !== true) return devices;
      const address = endpoint(args.host, args.port);
      let phone = findWirelessPhone(devices, address);
      if (!phone && devices.some((phone) => phone.transport === 'Wi-Fi' && phone.state === 'device')) {
        const services = await host.device.discoverWireless().catch(() => []);
        phone = findWirelessPhone(devices, address, services);
      }
      if (!phone) throw Error(tr('common.wirelessConnectionFailed'));
      return { serial: phone.serial };
    }
    case 'device.disconnect': {
      const { serial } = args;
      if (!isWirelessSerial(serial)) throw new Error(tr('host.usbDeviceDisconnect'));
      const affected = host.state.tasks.some(
        (task) =>
          !ended.has(task.status) && (task.devices?.deviceIds?.includes(serial) || task.serial === serial),
      );
      const usingPhone =
        (host.manual && host.state.serial === serial) || host.takeoverRequest?.serial === serial;
      if (args.confirmed !== true && (affected || usingPhone)) return { confirmationRequired: true };
      await host.device.disconnect(serial);
      return host.refreshDevices();
    }
    case 'device.alias': {
      if (String(args.name).trim().length > 30) throw new Error(tr('host.deviceAliasesContain'));
      host.state.settings.aliases[args.serial] = String(args.name).trim();
      await host.persist();
      const names = new Map(
        availablePhones(host.devices, host.state.settings).map((phone) => [phone.id, phone.name]),
      );
      for (const task of host.state.tasks.filter((task) => !ended.has(task.status)))
        task.availableDevices = task.availableDevices?.map((phone) =>
          names.has(phone.id) ? { ...phone, name: names.get(phone.id) } : phone,
        );
      host.changed();
      return host.snapshot();
    }
  }
}
