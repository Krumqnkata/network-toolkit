import { create } from 'zustand';

import { DNS_RECORD_TYPES } from '../../../domain/algorithms/dns';
import { isIPv4 } from '../../../domain/algorithms/ip';
import {
  EMPTY_PROBES,
  clockSkewMinutes,
  diagnoseNoInternet,
  type Diagnosis,
  type DiagnosisFacts,
  type Probes,
} from '../../../domain/algorithms/noInternet';
import type { NetworkSnapshot } from '../../../domain/models/network';
import { getNetworkSnapshot } from '../../../native/network';
import { dnsQuery, httpRequest, ping, tcpConnect } from '../../../native/netTools';
import {
  hasLocalNetwork,
  requestLocalNetwork,
} from '../../../services/permissions/localNetworkPermission';
import { logError, toAppError, type AppError } from '../../../utils/errors';

/** Public addresses that answer on 443 from almost anywhere. */
export const PUBLIC_HOSTS = ['1.1.1.1', '8.8.8.8'] as const;
export const DNS_TEST_NAME = 'example.com';
export const PORTAL_URL = 'http://connectivitycheck.gstatic.com/generate_204';
export const HTTPS_URL = 'https://www.google.com/generate_204';

interface DiagnoseState {
  running: boolean;
  diagnosis: Diagnosis | null;
  facts: DiagnosisFacts | null;
  finishedAt: number | null;
  error: AppError | null;
  runId: number;
  set: (patch: Partial<Omit<DiagnoseState, 'set'>>) => void;
}

export const useDiagnoseStore = create<DiagnoseState>()(set => ({
  running: false,
  diagnosis: null,
  facts: null,
  finishedAt: null,
  error: null,
  runId: 0,
  set: patch => set(patch),
}));

export function factsFrom(
  snapshot: NetworkSnapshot,
  probes: Probes = EMPTY_PROBES,
): DiagnosisFacts {
  // On a wired network the gateway is the cable's, even when Wi-Fi is the default.
  const gateway = snapshot.transport === 'cellular' ? null : snapshot.gateways.find(isIPv4) ?? null;
  return {
    transport: snapshot.transport,
    airplaneMode: snapshot.airplaneMode ?? null,
    wifiEnabled: snapshot.wifiEnabled ?? null,
    isVpn: snapshot.isVpn,
    ethernet: snapshot.ethernet ?? null,
    wifiRssi: snapshot.wifi?.rssi ?? null,
    cellularLevel: snapshot.cellularLevel,
    ipv4: snapshot.addresses.find(address => address.family === 'ipv4')?.address ?? null,
    hasGlobalIpv6: snapshot.addresses.some(
      address => address.family === 'ipv6' && address.scope === 'global',
    ),
    gateway,
    // Hostname mode only; "automatic" Private DNS falls back by itself.
    privateDnsServer: snapshot.privateDnsServer ?? null,
    validated: snapshot.isValidated,
    captivePortal: snapshot.isCaptivePortal,
    probes,
  };
}

async function settle<T>(task: () => Promise<T>): Promise<T | null> {
  try {
    return await task();
  } catch (error) {
    logError('no-internet', error);
    return null;
  }
}

async function routerAnswers(gateway: string): Promise<boolean> {
  const [pinged, dns, web] = await Promise.all([
    settle(() => ping(gateway, { family: 'ipv4', timeoutMs: 1500 })),
    settle(() => tcpConnect(gateway, 53, 'ipv4', 1500)),
    settle(() => tcpConnect(gateway, 80, 'ipv4', 1500)),
  ]);
  return (
    pinged?.status === 'reply' ||
    // A refused connection still proves the router is alive.
    [dns, web].some(result => result?.status === 'open' || result?.status === 'refused')
  );
}

async function internetAnswers(): Promise<boolean> {
  const results = await Promise.all(
    PUBLIC_HOSTS.map(host => settle(() => tcpConnect(host, 443, 'ipv4', 3000))),
  );
  return results.some(result => result?.status === 'open');
}

/** A router beyond ours answers a TTL-limited ping: the line to the provider works. */
async function beyondGateway(gateway: string | null): Promise<boolean> {
  for (const ttl of [2, 3, 4]) {
    const probe = await settle(() =>
      ping(PUBLIC_HOSTS[0], { family: 'ipv4', ttl, timeoutMs: 1500 }),
    );
    if (!probe) continue;
    if (probe.status === 'reply') return true;
    if (probe.status === 'ttl-exceeded' && probe.from && probe.from !== gateway) return true;
  }
  return false;
}

async function resolves(server: string | null): Promise<boolean> {
  const result = await settle(() => dnsQuery(DNS_TEST_NAME, DNS_RECORD_TYPES.A, server, 3000));
  return !!result && result.rcode === 0 && result.answers.length > 0;
}

/**
 * Runs the layers in order and publishes the diagnosis after each probe, so
 * the screen fills in step by step. Stops probing at the first broken layer.
 */
export async function runDiagnosis(): Promise<void> {
  const store = useDiagnoseStore.getState();
  const runId = store.runId + 1;
  const active = () => useDiagnoseStore.getState().runId === runId;
  store.set({ runId, running: true, error: null, diagnosis: null, facts: null });

  try {
    const snapshot = await getNetworkSnapshot();
    if (!active()) return;
    const probes: Probes = { ...EMPTY_PROBES };
    const publish = () => {
      const facts = factsFrom(snapshot, { ...probes });
      useDiagnoseStore.getState().set({ facts, diagnosis: diagnoseNoInternet(facts) });
      return useDiagnoseStore.getState().diagnosis!;
    };
    let diagnosis = publish();
    const stopped = () => !active() || diagnosis.cause !== null;

    const facts = factsFrom(snapshot);
    if (!stopped() && facts.gateway) {
      // Android 17 asks before the app may talk to the router.
      const local = (await hasLocalNetwork()) || (await requestLocalNetwork()) === 'granted';
      probes.gateway = local ? await routerAnswers(facts.gateway) : true;
      diagnosis = publish();
    }
    if (!stopped()) {
      probes.internet = await internetAnswers();
      if (!probes.internet) probes.beyondGateway = await beyondGateway(facts.gateway);
      diagnosis = publish();
    }
    if (!stopped()) {
      probes.dnsSystem = await resolves(null);
      if (!probes.dnsSystem) probes.dnsDirect = await resolves(PUBLIC_HOSTS[0]);
      diagnosis = publish();
    }
    if (!stopped()) {
      const portal = await settle(() => httpRequest(PORTAL_URL, 'GET', 0, 5000));
      const first = portal?.hops[0];
      probes.portal = first ? first.status !== 204 : null;
      const date =
        first?.headers.find(header => header.name.toLowerCase() === 'date')?.value ?? null;
      probes.clockSkewMinutes = clockSkewMinutes(date, Date.now());
      if (probes.portal === null) probes.portal = false;
      diagnosis = publish();
    }
    if (!stopped()) {
      const secure = await settle(() => httpRequest(HTTPS_URL, 'HEAD', 3, 6000));
      probes.https = !!secure && secure.hops.length > 0;
      diagnosis = publish();
    }
    if (active()) useDiagnoseStore.getState().set({ running: false, finishedAt: Date.now() });
  } catch (error) {
    logError('no-internet', error);
    if (active()) useDiagnoseStore.getState().set({ running: false, error: toAppError(error) });
  }
}

export type SiteResult = 'works' | 'no-name' | 'no-answer' | 'no-https' | 'invalid';

/** Is it just this one website? Name, connection, then a secure request. */
export async function checkSite(input: string): Promise<{ host: string; result: SiteResult }> {
  const host = input
    .trim()
    .replace(/^[a-z]+:\/\//i, '')
    .split(/[/?#]/)[0]!
    .toLowerCase();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return { host, result: 'invalid' };
  const named = await settle(() => dnsQuery(host, DNS_RECORD_TYPES.A, null, 4000));
  if (
    !named ||
    named.rcode !== 0 ||
    !named.answers.some(answer => answer.type === DNS_RECORD_TYPES.A)
  ) {
    return { host, result: 'no-name' };
  }
  const connected = await settle(() => tcpConnect(host, 443, 'any', 4000));
  if (connected?.status !== 'open') return { host, result: 'no-answer' };
  const secure = await settle(() => httpRequest(`https://${host}/`, 'HEAD', 3, 8000));
  return { host, result: secure && secure.hops.length ? 'works' : 'no-https' };
}
