/**
 * "Why is there no internet?" — walks the connection from the phone outwards
 * and stops at the first layer that is broken:
 *
 *   phone → connection (Wi-Fi, cable, mobile) → address → router →
 *   provider → internet → names (DNS) → sign-in page → secure websites
 *
 * Every layer has its own cause and fix. Pure, unit-tested.
 */
import type { EthernetState } from '../models/network';

export type StepId =
  | 'phone'
  | 'connection'
  | 'address'
  | 'router'
  | 'provider'
  | 'internet'
  | 'dns'
  | 'portal'
  | 'web';

export const STEP_ORDER: readonly StepId[] = [
  'phone',
  'connection',
  'address',
  'router',
  'provider',
  'internet',
  'dns',
  'portal',
  'web',
];

export type StepState = 'ok' | 'warn' | 'fail' | 'skip' | 'pending';

export type CauseId =
  | 'airplane'
  | 'wifi-off'
  | 'not-connected'
  | 'cable-no-link'
  | 'no-address'
  | 'no-gateway'
  | 'router-down'
  | 'router-offline'
  | 'mobile-data'
  | 'provider-outage'
  | 'private-dns'
  | 'dns-router'
  | 'dns-blocked'
  | 'sign-in'
  | 'clock'
  | 'https-blocked';

export type NoteId =
  | 'weak-wifi'
  | 'weak-cellular'
  | 'vpn'
  | 'ethernet-no-internet'
  | 'router-ignores-ping'
  | 'android-unvalidated';

export interface Probes {
  /** The router answered a ping or a TCP connection. */
  gateway: boolean | null;
  /** A router beyond ours answered a TTL-limited probe (the line to the provider works). */
  beyondGateway: boolean | null;
  /** A TCP connection to a public address (1.1.1.1 / 8.8.8.8 port 443) worked. */
  internet: boolean | null;
  /** The phone's own DNS resolved a name. */
  dnsSystem: boolean | null;
  /** A public DNS server, asked directly, resolved the name. */
  dnsDirect: boolean | null;
  /** The connectivity check came back as a sign-in page instead of "204". */
  portal: boolean | null;
  /** An HTTPS request worked. */
  https: boolean | null;
  /** Difference between the phone's clock and a server's (minutes, signed). */
  clockSkewMinutes: number | null;
}

export interface DiagnosisFacts {
  transport: string;
  airplaneMode: boolean | null;
  wifiEnabled: boolean | null;
  isVpn: boolean;
  ethernet: EthernetState | null;
  wifiRssi: number | null;
  cellularLevel: number | null;
  ipv4: string | null;
  hasGlobalIpv6: boolean;
  gateway: string | null;
  privateDnsServer: string | null;
  validated: boolean;
  captivePortal: boolean;
  probes: Probes;
}

export interface Step {
  id: StepId;
  state: StepState;
}

export interface Diagnosis {
  steps: Step[];
  /** The first broken layer's cause; null when everything works. */
  cause: CauseId | null;
  notes: NoteId[];
  /** Which kind of connection was diagnosed. */
  link: 'wifi' | 'ethernet' | 'cellular' | 'none' | 'other';
}

export const EMPTY_PROBES: Probes = {
  gateway: null,
  beyondGateway: null,
  internet: null,
  dnsSystem: null,
  dnsDirect: null,
  portal: null,
  https: null,
  clockSkewMinutes: null,
};

/** A clock this far off breaks HTTPS certificates. */
const CLOCK_LIMIT_MINUTES = 10;

export function linkOf(facts: Pick<DiagnosisFacts, 'transport'>): Diagnosis['link'] {
  switch (facts.transport) {
    case 'wifi':
    case 'ethernet':
    case 'cellular':
    case 'none':
      return facts.transport;
    default:
      return 'other';
  }
}

/**
 * Evaluates the layers in order. Layers after the first failure are
 * "skip" (not reached); layers whose probe has not run yet are "pending".
 */
export function diagnoseNoInternet(facts: DiagnosisFacts): Diagnosis {
  const steps = new Map<StepId, StepState>();
  const notes: NoteId[] = [];
  const link = linkOf(facts);
  const cellular = link === 'cellular';
  const p = facts.probes;
  let cause: CauseId | null = null;

  const fail = (id: StepId, why: CauseId) => {
    steps.set(id, 'fail');
    cause = why;
  };
  const result = (): Diagnosis => {
    let broken = false;
    const list = STEP_ORDER.map(id => {
      if (broken) return { id, state: 'skip' as const };
      const state = steps.get(id) ?? 'pending';
      if (state === 'fail') broken = true;
      return { id, state };
    });
    return { steps: list, cause, notes, link };
  };

  // 1. The phone itself.
  if (link === 'none') {
    const wired = facts.ethernet;
    if (facts.airplaneMode && !wired?.linkUp) {
      fail('phone', 'airplane');
      return result();
    }
    if (wired?.adapter && !wired.linkUp) {
      steps.set('phone', 'ok');
      fail('connection', 'cable-no-link');
      return result();
    }
    if (wired?.linkUp && !wired.hasAddress) {
      steps.set('phone', 'ok');
      steps.set('connection', 'ok');
      fail('address', 'no-address');
      return result();
    }
    if (facts.wifiEnabled === false) {
      fail('phone', 'wifi-off');
      return result();
    }
    steps.set('phone', 'ok');
    fail('connection', 'not-connected');
    return result();
  }
  steps.set('phone', 'ok');

  // 2. The connection: Wi-Fi signal, cable link, mobile signal.
  if (link === 'wifi' && facts.wifiRssi !== null && facts.wifiRssi < -80) {
    steps.set('connection', 'warn');
    notes.push('weak-wifi');
  } else if (cellular && facts.cellularLevel !== null && facts.cellularLevel <= 1) {
    steps.set('connection', 'warn');
    notes.push('weak-cellular');
  } else {
    steps.set('connection', 'ok');
  }
  if (facts.isVpn) notes.push('vpn');
  if (facts.ethernet?.linkUp && !facts.ethernet.active && !facts.ethernet.validated) {
    notes.push('ethernet-no-internet');
  }

  // 3. An address from the router (DHCP). 169.254.x.x means DHCP failed.
  const noIpv4 = !facts.ipv4 || facts.ipv4.startsWith('169.254.');
  if (noIpv4 && !facts.hasGlobalIpv6) {
    fail('address', 'no-address');
    return result();
  }
  steps.set('address', 'ok');

  // 4. The router (not on mobile data).
  if (cellular) {
    steps.set('router', 'ok');
  } else if (!facts.gateway) {
    fail('router', 'no-gateway');
    return result();
  } else if (p.gateway === null) {
    return result();
  } else if (p.gateway || p.internet) {
    steps.set('router', 'ok');
    if (!p.gateway) notes.push('router-ignores-ping');
  } else {
    fail('router', 'router-down');
    return result();
  }

  // 5–6. The provider's line and the internet beyond it.
  if (p.internet === null) return result();
  if (p.internet) {
    steps.set('provider', 'ok');
    steps.set('internet', 'ok');
  } else if (p.beyondGateway === null) {
    return result();
  } else if (p.beyondGateway) {
    steps.set('provider', 'ok');
    fail('internet', 'provider-outage');
    return result();
  } else {
    fail('provider', cellular ? 'mobile-data' : 'router-offline');
    return result();
  }

  // 7. Names (DNS).
  if (p.dnsSystem === null) return result();
  if (!p.dnsSystem) {
    fail(
      'dns',
      facts.privateDnsServer ? 'private-dns' : p.dnsDirect ? 'dns-router' : 'dns-blocked',
    );
    return result();
  }
  steps.set('dns', 'ok');

  // 8. A sign-in page (hotel, café, airport).
  if (p.portal === null && !facts.captivePortal) return result();
  if (p.portal || facts.captivePortal) {
    fail('portal', 'sign-in');
    return result();
  }
  steps.set('portal', 'ok');

  // 9. Secure websites, and a clock that breaks them.
  if (p.clockSkewMinutes !== null && Math.abs(p.clockSkewMinutes) >= CLOCK_LIMIT_MINUTES) {
    fail('web', 'clock');
    return result();
  }
  if (p.https === null) return result();
  if (!p.https) {
    fail('web', 'https-blocked');
    return result();
  }
  steps.set('web', 'ok');

  if (!facts.validated) notes.push('android-unvalidated');
  return result();
}

/** `Date` header → minutes between the server's clock and the phone's. */
export function clockSkewMinutes(dateHeader: string | null, phoneNow: number): number | null {
  if (!dateHeader) return null;
  const server = Date.parse(dateHeader);
  if (Number.isNaN(server)) return null;
  return Math.round((phoneNow - server) / 60_000);
}
