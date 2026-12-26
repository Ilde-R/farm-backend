import WebSocket from 'ws';
import { DeviceConnectionRegistry } from './device-connection.registry';

describe('DeviceConnectionRegistry - aislamiento multi-tenant', () => {
  it('sendToDevice y closeByBlowerId solo afectan al tenant correcto aunque compartan blowerId', () => {
    const registry = new DeviceConnectionRegistry();

    const socketA = {
      readyState: WebSocket.OPEN,
      send: jest.fn(),
      close: jest.fn(),
    } as unknown as WebSocket;

    const socketB = {
      readyState: WebSocket.OPEN,
      send: jest.fn(),
      close: jest.fn(),
    } as unknown as WebSocket;

    registry.register(socketA, {
      tenantId: 'tenant-A',
      blowerId: 'blower',
      blowerConfigId: 'cfg-A',
    });
    registry.register(socketB, {
      tenantId: 'tenant-B',
      blowerId: 'blower',
      blowerConfigId: 'cfg-B',
    });

    registry.sendToDevice('tenant-B', 'blower', {
      event: 'update_threshold',
      data: { blowerId: 'blower', threshold: 3.0 },
    });

    expect(socketB.send).toHaveBeenCalledTimes(1);
    expect(socketA.send).not.toHaveBeenCalled();

    registry.closeByBlowerId('tenant-B', 'blower', 'key_revoked');

    expect(socketB.close).toHaveBeenCalledWith(4001, 'key_revoked');
    expect(socketA.close).not.toHaveBeenCalled();
  });
});
