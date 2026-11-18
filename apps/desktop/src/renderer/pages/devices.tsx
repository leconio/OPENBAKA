import type { MouseEvent } from 'react';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { useUiStore } from '../state/ui.js';
import { deviceName, statusLabel } from '../lib/helpers.js';
import { Tooltip } from '../components/tooltip.js';
import { Icon } from '../components/icon.js';

export function DevicesPage() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  useUiStore((state) => state.galleryVersion);
  if (!snapshot) return null;
  const phones = snapshot.devices || [];

  function open(phone: any) {
    if (phone.state === 'device') void host.inspectDevice(phone.serial);
    else host.manageDevice(phone.serial);
  }

  function manage(event: MouseEvent, phone: any) {
    event.preventDefault();
    host.manageDevice(phone.serial);
  }

  return (
    <div className="page phone-library" data-scroll="devices">
      {phones.length ? (
        <div className="phone-gallery">
          {phones.map((phone: any) => {
            const name = deviceName(snapshot, phone.serial);
            const thumbnail = host.thumbnail(phone.serial);
            const owned = host.agentOwned(phone.serial);
            const overlay = owned && !!thumbnail;
            const status = owned
              ? tr('desktop.operating')
              : phone.state !== 'device'
                ? statusLabel(phone.state)
                : '';
            return (
              <Tooltip
                key={phone.serial}
                label={[name, statusLabel(phone.state), phone.transport].filter(Boolean).join(' · ')}
              >
                <button
                  type="button"
                  className={`phone-card${owned ? ' agent-owned' : ''}`}
                  data-serial={phone.serial}
                  onClick={() => open(phone)}
                  onContextMenu={(event) => manage(event, phone)}
                >
                  <span className="phone-card-picture">
                    {thumbnail ? (
                      <img src={thumbnail} alt="" draggable={false} />
                    ) : (
                      <span className="phone-card-placeholder">
                        <Icon name="phone" />
                      </span>
                    )}
                    {overlay ? <span className="phone-agent-overlay">{status}</span> : null}
                  </span>
                  <span className="phone-card-label">
                    <span className="phone-card-name">{name}</span>
                    {status && !overlay ? <span className="phone-card-status">{status}</span> : null}
                  </span>
                </button>
              </Tooltip>
            );
          })}
        </div>
      ) : (
        <div className="empty device-empty">
          <Icon name="devices" className="button-icon" />
          <h2>{tr('desktop.connectFirstPhone')}</h2>
        </div>
      )}
    </div>
  );
}
