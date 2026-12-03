import {
  EMPTY_PROBES,
  clockSkewMinutes,
  diagnoseNoInternet,
  type DiagnosisFacts,
  type Probes,
  type StepState,
} from '../noInternet';

const ALL_OK: Probes = {
  gateway: true,
  beyondGateway: null,
  internet: true,
  dnsSystem: true,
  dnsDirect: null,
  portal: false,
  https: true,
  clockSkewMinutes: 0,
};

const wifi = (overrides: Partial<DiagnosisFacts> = {}, probes: Partial<Probes> = {}) =>
  ({
    transport: 'wifi',
    airplaneMode: false,
    wifiEnabled: true,
    isVpn: false,
    ethernet: null,
    wifiRssi: -55,
    cellularLevel: null,
    ipv4: '192.168.1.23',
    hasGlobalIpv6: false,
    gateway: '192.168.1.1',
    privateDnsServer: null,
    validated: true,
    captivePortal: false,
    ...overrides,
    probes: { ...ALL_OK, ...probes },
  } satisfies DiagnosisFacts);

const offline = (overrides: Partial<DiagnosisFacts> = {}) =>
  wifi({ transport: 'none', ipv4: null, gateway: null, wifiRssi: null, ...overrides });

const cable = {
  adapter: true,
  linkUp: true,
  hasAddress: true,
  active: true,
  validated: true,
  gateway: '192.168.1.1',
};

const states = (facts: DiagnosisFacts): Record<string, StepState> =>
  Object.fromEntries(diagnoseNoInternet(facts).steps.map(step => [step.id, step.state]));

describe('diagnoseNoInternet', () => {
  it('passes every layer of a working Wi-Fi connection', () => {
    const result = diagnoseNoInternet(wifi());
    expect(result.cause).toBeNull();
    expect(result.link).toBe('wifi');
    expect(result.steps.every(step => step.state === 'ok')).toBe(true);
    expect(result.notes).toEqual([]);
  });

  describe('the phone', () => {
    it('finds airplane mode', () => {
      expect(diagnoseNoInternet(offline({ airplaneMode: true })).cause).toBe('airplane');
    });

    it('finds Wi-Fi switched off', () => {
      const result = diagnoseNoInternet(offline({ wifiEnabled: false }));
      expect(result.cause).toBe('wifi-off');
      expect(states(offline({ wifiEnabled: false })).connection).toBe('skip');
    });

    it('finds a phone that has not joined any network', () => {
      const facts = offline();
      expect(diagnoseNoInternet(facts).cause).toBe('not-connected');
      expect(states(facts)).toMatchObject({ phone: 'ok', connection: 'fail', address: 'skip' });
    });
  });

  describe('an Ethernet cable', () => {
    it('finds an adapter whose cable has no link', () => {
      const facts = offline({
        ethernet: { ...cable, linkUp: false, hasAddress: false, active: false },
      });
      expect(diagnoseNoInternet(facts).cause).toBe('cable-no-link');
      expect(states(facts)).toMatchObject({ phone: 'ok', connection: 'fail' });
    });

    it('finds a cable link without an address from the router', () => {
      const facts = offline({ ethernet: { ...cable, hasAddress: false, active: false } });
      expect(diagnoseNoInternet(facts).cause).toBe('no-address');
      expect(states(facts)).toMatchObject({ connection: 'ok', address: 'fail' });
    });

    it('checks a linked cable even in airplane mode', () => {
      const facts = offline({
        airplaneMode: true,
        ethernet: { ...cable, linkUp: false, hasAddress: false, active: false },
      });
      expect(diagnoseNoInternet(facts).cause).toBe('airplane');
      const linked = offline({ airplaneMode: true, ethernet: { ...cable, hasAddress: false } });
      expect(diagnoseNoInternet(linked).cause).toBe('no-address');
    });

    it('diagnoses a working cable as its own link', () => {
      const result = diagnoseNoInternet(
        wifi({ transport: 'ethernet', ethernet: cable, wifiRssi: null }),
      );
      expect(result.link).toBe('ethernet');
      expect(result.cause).toBeNull();
    });

    it('notes a cable without internet when the phone falls back to Wi-Fi', () => {
      const result = diagnoseNoInternet(
        wifi({ ethernet: { ...cable, active: false, validated: false } }),
      );
      expect(result.cause).toBeNull();
      expect(result.notes).toContain('ethernet-no-internet');
    });

    it('finds a router behind the cable that has no internet', () => {
      const facts = wifi(
        { transport: 'ethernet', ethernet: cable, wifiRssi: null, validated: false },
        { internet: false, beyondGateway: false },
      );
      expect(diagnoseNoInternet(facts).cause).toBe('router-offline');
    });
  });

  describe('address and router', () => {
    it('treats 169.254.x.x as no address', () => {
      expect(diagnoseNoInternet(wifi({ ipv4: '169.254.10.2' })).cause).toBe('no-address');
    });

    it('accepts a global IPv6 address without IPv4', () => {
      expect(diagnoseNoInternet(wifi({ ipv4: null, hasGlobalIpv6: true })).cause).toBeNull();
    });

    it('finds a network without a gateway', () => {
      expect(diagnoseNoInternet(wifi({ gateway: null })).cause).toBe('no-gateway');
    });

    it('finds a router that does not answer', () => {
      const facts = wifi({}, { gateway: false, internet: false });
      expect(diagnoseNoInternet(facts).cause).toBe('router-down');
      expect(states(facts)).toMatchObject({ address: 'ok', router: 'fail', provider: 'skip' });
    });

    it('accepts a silent router that passes traffic', () => {
      const result = diagnoseNoInternet(wifi({}, { gateway: false }));
      expect(result.cause).toBeNull();
      expect(result.notes).toContain('router-ignores-ping');
    });
  });

  describe('provider and internet', () => {
    it('blames the router line when nothing gets past it', () => {
      const facts = wifi({}, { internet: false, beyondGateway: false });
      expect(diagnoseNoInternet(facts).cause).toBe('router-offline');
      expect(states(facts)).toMatchObject({ router: 'ok', provider: 'fail', internet: 'skip' });
    });

    it('blames the provider when its network answers but the internet does not', () => {
      const facts = wifi({}, { internet: false, beyondGateway: true });
      expect(diagnoseNoInternet(facts).cause).toBe('provider-outage');
      expect(states(facts)).toMatchObject({ provider: 'ok', internet: 'fail' });
    });

    it('blames mobile data on a cellular connection, and skips the router', () => {
      const facts = wifi(
        { transport: 'cellular', gateway: null, wifiRssi: null, cellularLevel: 3 },
        { gateway: null, internet: false, beyondGateway: false },
      );
      expect(diagnoseNoInternet(facts).cause).toBe('mobile-data');
      expect(states(facts).router).toBe('ok');
    });
  });

  describe('names, sign-in and secure websites', () => {
    it('blames Private DNS when it is set', () => {
      const facts = wifi(
        { privateDnsServer: 'dns.broken.example' },
        { dnsSystem: false, dnsDirect: true },
      );
      expect(diagnoseNoInternet(facts).cause).toBe('private-dns');
    });

    it('blames the router DNS when a public server answers', () => {
      expect(diagnoseNoInternet(wifi({}, { dnsSystem: false, dnsDirect: true })).cause).toBe(
        'dns-router',
      );
    });

    it('finds blocked DNS when no server answers', () => {
      expect(diagnoseNoInternet(wifi({}, { dnsSystem: false, dnsDirect: false })).cause).toBe(
        'dns-blocked',
      );
    });

    it('finds a sign-in page from the probe or from Android', () => {
      expect(diagnoseNoInternet(wifi({}, { portal: true })).cause).toBe('sign-in');
      expect(diagnoseNoInternet(wifi({ captivePortal: true }, { portal: null })).cause).toBe(
        'sign-in',
      );
    });

    it('finds a wrong clock before blaming HTTPS', () => {
      expect(diagnoseNoInternet(wifi({}, { clockSkewMinutes: -90, https: false })).cause).toBe(
        'clock',
      );
      expect(diagnoseNoInternet(wifi({}, { clockSkewMinutes: 3, https: false })).cause).toBe(
        'https-blocked',
      );
    });
  });

  describe('notes', () => {
    it('notes weak signals and a VPN without failing', () => {
      const result = diagnoseNoInternet(wifi({ wifiRssi: -85, isVpn: true }));
      expect(result.cause).toBeNull();
      expect(result.notes).toEqual(['weak-wifi', 'vpn']);
      expect(states(wifi({ wifiRssi: -85 })).connection).toBe('warn');
      const mobile = wifi({
        transport: 'cellular',
        gateway: null,
        wifiRssi: null,
        cellularLevel: 1,
      });
      expect(diagnoseNoInternet(mobile).notes).toContain('weak-cellular');
    });

    it('notes when Android calls a working network "no internet"', () => {
      expect(diagnoseNoInternet(wifi({ validated: false })).notes).toContain('android-unvalidated');
    });
  });

  it('marks layers whose probe has not run as pending', () => {
    const facts = wifi({}, { ...EMPTY_PROBES });
    expect(diagnoseNoInternet(facts).cause).toBeNull();
    expect(states(facts)).toMatchObject({
      phone: 'ok',
      connection: 'ok',
      address: 'ok',
      router: 'pending',
      internet: 'pending',
      web: 'pending',
    });
  });
});

describe('clockSkewMinutes', () => {
  it('compares the server clock with the phone', () => {
    const server = 'Thu, 03 Dec 2026 10:00:00 GMT';
    expect(clockSkewMinutes(server, Date.UTC(2026, 11, 3, 10, 0, 20))).toBe(0);
    expect(clockSkewMinutes(server, Date.UTC(2026, 11, 3, 12, 0, 0))).toBe(120);
    expect(clockSkewMinutes(server, Date.UTC(2026, 11, 3, 9, 30, 0))).toBe(-30);
  });

  it('ignores a missing or broken header', () => {
    expect(clockSkewMinutes(null, 0)).toBeNull();
    expect(clockSkewMinutes('yesterday-ish', 0)).toBeNull();
  });
});
