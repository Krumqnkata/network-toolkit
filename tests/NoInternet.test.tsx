import { render, screen, userEvent, waitFor } from '@testing-library/react-native';
import React from 'react';
import { Linking } from 'react-native';

import { App } from '../src/app/App';
import { useDiagnoseStore } from '../src/features/no-internet/services/diagnose';
import NativeNetToolsModule from '../src/native/specs/NativeNetToolsModule';
import NativeNetworkModule from '../src/native/specs/NativeNetworkModule';
import NativeStorageModule from '../src/native/specs/NativeStorageModule';
import { offlineSnapshot, wifiSnapshot } from './fixtures/networkSnapshot';

const native = NativeNetToolsModule as jest.Mocked<typeof NativeNetToolsModule>;
const network = NativeNetworkModule as jest.Mocked<typeof NativeNetworkModule>;

const probe = (overrides: Record<string, unknown> = {}) => ({
  address: '192.168.1.1',
  family: 'ipv4',
  method: 'icmp',
  status: 'reply',
  rttMs: 2,
  ttl: 64,
  from: '192.168.1.1',
  ...overrides,
});

const dnsResult = (overrides: Record<string, unknown> = {}) => ({
  server: 'system',
  durationMs: 4,
  rcode: 0,
  authoritative: false,
  truncated: false,
  answers: [{ name: 'example.com', type: 1, ttl: 60, data: '93.184.216.34' }],
  authority: [],
  ...overrides,
});

const hop = (url: string, status: number) => ({
  hops: [
    {
      url,
      status,
      statusText: '',
      protocol: 'http/1.1',
      cipherSuite: null,
      durationMs: 30,
      headers: [{ name: 'Date', value: new Date().toUTCString() }],
    },
  ],
});

const tcp = (host: string, status: string) => ({
  address: host,
  family: 'ipv4',
  status,
  connectMs: status === 'open' ? 10 : null,
  message: null,
});

async function openTool() {
  const user = userEvent.setup();
  await render(<App />);
  await user.press(screen.getByRole('button', { name: /^Tools, tab/ }));
  await user.press(screen.getByRole('button', { name: /^Why No Internet\?/ }));
  return user;
}

describe('Why no internet', () => {
  const initial = useDiagnoseStore.getState();

  beforeEach(() => {
    useDiagnoseStore.setState(initial, true);
    NativeStorageModule.setSetting('update.auto', 'false');
    network.getNetworkSnapshot.mockResolvedValue(wifiSnapshot);
    native.ping.mockReset().mockResolvedValue(probe());
    native.dnsQuery.mockReset().mockResolvedValue(dnsResult());
    native.tcpConnect.mockReset().mockImplementation(async host => tcp(host, 'open'));
    native.httpRequest
      .mockReset()
      .mockImplementation(async url => hop(url, url.startsWith('http:') ? 204 : 200));
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('walks every layer and says the internet works, then checks one website', async () => {
    const user = await openTool();

    expect(await screen.findByTestId('no-internet-all-good')).toHaveTextContent(
      /The internet works/,
    );
    expect(screen.getByLabelText('Router: Works, 192.168.1.1')).toBeOnTheScreen();
    expect(screen.getByLabelText('Website names (DNS): Works')).toBeOnTheScreen();
    expect(screen.getByLabelText('Secure websites (HTTPS): Works')).toBeOnTheScreen();

    await user.type(screen.getByTestId('no-internet-site'), 'https://Example.com/page');
    await user.press(screen.getByTestId('no-internet-site-check'));
    expect(await screen.findByTestId('no-internet-site-result')).toHaveTextContent(
      /^example.com works from here/,
    );
  });

  it('stops at a router that has no internet and explains the fix', async () => {
    native.tcpConnect.mockImplementation(async (host, port) =>
      tcp(host, host === '192.168.1.1' && port === 80 ? 'open' : 'timeout'),
    );
    native.ping.mockImplementation(async (host, _family, ttl) =>
      ttl > 0 ? probe({ status: 'ttl-exceeded', from: '192.168.1.1' }) : probe({ address: host }),
    );
    await openTool();

    expect(await screen.findByTestId('no-internet-cause')).toHaveTextContent(
      /Your router has no internet/,
    );
    expect(screen.getByLabelText('Router: Works, 192.168.1.1')).toBeOnTheScreen();
    expect(screen.getByLabelText('Line to the provider: Broken here')).toBeOnTheScreen();
    expect(screen.getByLabelText('Website names (DNS): Not checked')).toBeOnTheScreen();
    // It stopped: no name lookups or web requests after the broken layer.
    expect(native.dnsQuery).not.toHaveBeenCalled();
    expect(native.httpRequest).not.toHaveBeenCalled();
  });

  it('finds a sign-in page and opens it', async () => {
    native.httpRequest.mockImplementation(async url => hop(url, 302));
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const user = await openTool();

    expect(await screen.findByTestId('no-internet-cause')).toHaveTextContent(
      /This network needs you to sign in/,
    );
    await user.press(screen.getByTestId('no-internet-sign-in'));
    expect(openURL).toHaveBeenCalledWith('http://neverssl.com');
  });

  it('finds an Ethernet cable without a link', async () => {
    network.getNetworkSnapshot.mockResolvedValue({
      ...offlineSnapshot,
      ethernet: {
        adapter: true,
        linkUp: false,
        hasAddress: false,
        active: false,
        validated: false,
        gateway: null,
      },
    });
    await openTool();

    expect(await screen.findByTestId('no-internet-cause')).toHaveTextContent(
      /The cable has no connection/,
    );
    expect(screen.getByLabelText('Cable (Ethernet): Broken here')).toBeOnTheScreen();
    expect(native.ping).not.toHaveBeenCalled();
  });

  it('offers the diagnosis from home when there is no internet', async () => {
    network.getNetworkSnapshot.mockResolvedValue(offlineSnapshot);
    const user = userEvent.setup();
    await render(<App />);

    await user.press(await screen.findByTestId('home-find-why'));

    await waitFor(() =>
      expect(screen.getByTestId('no-internet-cause')).toHaveTextContent(
        /Not connected to any network/,
      ),
    );
    expect(screen.getByTestId('no-internet-settings')).toHaveTextContent('Open Wi-Fi settings');
  });
});
