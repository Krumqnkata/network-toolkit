import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Share, StyleSheet, View } from 'react-native';

import { useTheme, type ThemeColors } from '../../../app/theme';
import {
  AppText,
  Badge,
  Button,
  Card,
  TextField,
  type BadgeTone,
} from '../../../components/common';
import { Icon, type IconName } from '../../../components/icons/Icon';
import type {
  CauseId,
  Diagnosis,
  DiagnosisFacts,
  Step,
  StepId,
  StepState,
} from '../../../domain/algorithms/noInternet';
import { useStrings, type Strings } from '../../../i18n';
import { ErrorNotice, FormCard, ToolFrame } from '../../network-tools/components/ToolFrame';
import { checkSite, runDiagnosis, useDiagnoseStore, type SiteResult } from '../services/diagnose';

/** Opens the sign-in page of a hotel or café network (plain HTTP, so it can be redirected). */
export const SIGN_IN_URL = 'http://neverssl.com';

const STATE_COLOR: Record<StepState, keyof ThemeColors> = {
  ok: 'success',
  warn: 'warning',
  fail: 'danger',
  skip: 'textMuted',
  pending: 'textSecondary',
};
const STATE_TONE: Record<'warn' | 'fail', BadgeTone> = {
  warn: 'warning',
  fail: 'danger',
};
const STATE_ICON: Partial<Record<StepState, IconName>> = {
  ok: 'check',
  warn: 'info',
};

/** Android settings screen that fixes each cause, where one exists. */
const SETTINGS_FOR: Partial<Record<CauseId, string>> = {
  airplane: 'android.settings.AIRPLANE_MODE_SETTINGS',
  'wifi-off': 'android.settings.WIFI_SETTINGS',
  'not-connected': 'android.settings.WIFI_SETTINGS',
  'no-address': 'android.settings.WIFI_SETTINGS',
  'mobile-data': 'android.settings.DATA_ROAMING_SETTINGS',
  'private-dns': 'android.settings.WIRELESS_SETTINGS',
  clock: 'android.settings.DATE_SETTINGS',
};

type ConnectionLabel = keyof Strings['noInternet']['steps']['connection'];

/** The kind of connection to name: a plugged-in adapter counts as the cable even before it links. */
function connectionKind(diagnosis: Diagnosis, facts: DiagnosisFacts | null): ConnectionLabel {
  if (diagnosis.link === 'none' && facts?.ethernet?.adapter) return 'ethernet';
  return diagnosis.link;
}

export function stepLabel(
  id: StepId,
  diagnosis: Diagnosis,
  facts: DiagnosisFacts | null,
  s: Strings,
): string {
  const t = s.noInternet.steps;
  const cellular = diagnosis.link === 'cellular';
  switch (id) {
    case 'connection':
      return t.connection[connectionKind(diagnosis, facts)];
    case 'address':
      return cellular ? t.addressCellular : t.address;
    case 'provider':
      return cellular ? t.providerCellular : t.provider;
    default:
      return t[id];
  }
}

/** A detail under the step: the address, the router, the Private DNS server. */
function stepDetail(step: Step, facts: DiagnosisFacts | null): string | null {
  if (!facts || step.state === 'skip' || step.state === 'pending') return null;
  switch (step.id) {
    case 'connection':
      return facts.wifiRssi !== null && facts.transport === 'wifi' ? `${facts.wifiRssi} dBm` : null;
    case 'address':
      return facts.ipv4;
    case 'router':
      return facts.gateway;
    case 'dns':
      return facts.privateDnsServer;
    default:
      return null;
  }
}

/** The steps to show: there is no router on mobile data. */
export function visibleSteps(diagnosis: Diagnosis): Step[] {
  return diagnosis.steps.filter(step => !(diagnosis.link === 'cellular' && step.id === 'router'));
}

export function causeText(
  cause: CauseId,
  facts: DiagnosisFacts | null,
  s: Strings,
): { title: string; why: string | null; steps: string[] } {
  const t = s.noInternet;
  const text = t.causes[cause] as {
    title: string;
    why?: (arg: string) => string;
    steps: () => string[];
  };
  const arg =
    cause === 'clock'
      ? t.minutes(Math.abs(facts?.probes.clockSkewMinutes ?? 0))
      : facts?.privateDnsServer ?? '';
  return { title: text.title, why: text.why?.(arg) ?? null, steps: text.steps() };
}

export function formatNoInternetReport(
  diagnosis: Diagnosis,
  facts: DiagnosisFacts | null,
  s: Strings,
): string {
  const t = s.noInternet;
  const cause = diagnosis.cause ? causeText(diagnosis.cause, facts, s) : null;
  return [
    t.reportTitle,
    '',
    ...visibleSteps(diagnosis).map(step => {
      const detail = stepDetail(step, facts);
      return `[${t.states[step.state]}] ${stepLabel(step.id, diagnosis, facts, s)}${
        detail ? ` · ${detail}` : ''
      }`;
    }),
    '',
    ...(cause
      ? [
          cause.title,
          ...(cause.why ? [cause.why] : []),
          ...cause.steps.map((line, index) => `${index + 1}. ${line}`),
        ]
      : [t.allGood.title]),
    ...diagnosis.notes.map(note => `• ${t.notes[note]}`),
  ].join('\n');
}

export function NoInternetScreen() {
  const theme = useTheme();
  const s = useStrings();
  const t = s.noInternet;
  const { running, diagnosis, facts, error, finishedAt } = useDiagnoseStore();

  // Opening the screen is the question; answer it right away.
  useEffect(() => {
    if (!useDiagnoseStore.getState().running) runDiagnosis();
  }, []);

  const cause = diagnosis?.cause ? causeText(diagnosis.cause, facts, s) : null;
  const settingsIntent = diagnosis?.cause ? SETTINGS_FOR[diagnosis.cause] : undefined;
  const allGood = !!diagnosis && !diagnosis.cause && !running && !!finishedAt;

  return (
    <ToolFrame toolId="no-internet">
      <FormCard>
        <AppText variant="caption" color="textSecondary">
          {t.intro}
        </AppText>
        <Button
          testID="no-internet-run"
          label={running ? t.running : finishedAt ? t.again : t.run}
          onPress={() => runDiagnosis()}
          busy={running}
          block
        />
      </FormCard>

      {error ? <ErrorNotice error={error} /> : null}

      {diagnosis ? (
        <Card padded={false} testID="no-internet-steps">
          {visibleSteps(diagnosis).map((step, index, list) => {
            const label = stepLabel(step.id, diagnosis, facts, s);
            const detail = stepDetail(step, facts);
            const color = theme.colors[STATE_COLOR[step.state]];
            const icon = STATE_ICON[step.state];
            const checking = step.state === 'pending' && running;
            return (
              <View
                key={step.id}
                testID={`no-internet-step-${step.id}`}
                accessible
                accessibilityLabel={`${label}: ${t.states[step.state]}${
                  detail ? `, ${detail}` : ''
                }`}
                style={[
                  styles.row,
                  {
                    gap: theme.spacing.md,
                    paddingHorizontal: theme.spacing.lg,
                    paddingVertical: theme.spacing.md,
                    borderBottomColor: theme.colors.border,
                    borderBottomWidth: index < list.length - 1 ? StyleSheet.hairlineWidth : 0,
                    backgroundColor:
                      step.state === 'fail' ? theme.colors.surfaceRaised : 'transparent',
                  },
                ]}
              >
                <View style={styles.marker}>
                  {checking ? (
                    <ActivityIndicator size="small" color={color} />
                  ) : step.state === 'fail' ? (
                    <View style={[styles.ring, { backgroundColor: color, borderColor: color }]}>
                      <Icon name="close" size={16} color={theme.colors.surface} />
                    </View>
                  ) : icon ? (
                    <Icon name={icon} size={28} color={color} />
                  ) : (
                    <View style={[styles.ring, { borderColor: theme.colors.border }]} />
                  )}
                </View>
                <View style={styles.flex}>
                  <AppText
                    variant="body"
                    color={step.state === 'skip' ? 'textMuted' : 'textPrimary'}
                  >
                    {label}
                  </AppText>
                  {detail ? (
                    <AppText variant="mono" color="textSecondary" style={styles.detail}>
                      {detail}
                    </AppText>
                  ) : null}
                </View>
                {step.state === 'fail' || step.state === 'warn' ? (
                  <Badge label={t.states[step.state]} tone={STATE_TONE[step.state]} />
                ) : null}
              </View>
            );
          })}
        </Card>
      ) : null}

      {cause && diagnosis?.cause ? (
        <Card testID="no-internet-cause">
          <View style={{ gap: theme.spacing.sm }}>
            <AppText variant="title" color="danger">
              {cause.title}
            </AppText>
            {cause.why ? <AppText variant="body">{cause.why}</AppText> : null}
            <AppText variant="caption" color="textSecondary">
              {t.whatToDo}
            </AppText>
            {cause.steps.map((line, index) => (
              <View key={line} style={[styles.numbered, { gap: theme.spacing.sm }]}>
                <AppText variant="body" color="textSecondary" style={styles.number}>
                  {`${index + 1}.`}
                </AppText>
                <AppText variant="body" style={styles.flex}>
                  {line}
                </AppText>
              </View>
            ))}
            {diagnosis.cause === 'sign-in' ? (
              <Button
                testID="no-internet-sign-in"
                label={t.openSignIn}
                onPress={() => Linking.openURL(SIGN_IN_URL)}
              />
            ) : settingsIntent ? (
              <Button
                testID="no-internet-settings"
                label={
                  settingsIntent === 'android.settings.WIFI_SETTINGS' ? t.openWifi : t.openSettings
                }
                variant="secondary"
                onPress={() =>
                  Linking.sendIntent(settingsIntent).catch(() => Linking.openSettings())
                }
              />
            ) : null}
          </View>
        </Card>
      ) : null}

      {allGood ? (
        <Card testID="no-internet-all-good">
          <View style={{ gap: theme.spacing.xs }}>
            <AppText variant="title" color="success">
              {t.allGood.title}
            </AppText>
            <AppText variant="caption" color="textSecondary">
              {t.allGood.body}
            </AppText>
          </View>
        </Card>
      ) : null}

      {diagnosis?.notes.length ? (
        <Card testID="no-internet-notes">
          <View style={{ gap: theme.spacing.sm }}>
            {diagnosis.notes.map(note => (
              <View key={note} style={[styles.numbered, { gap: theme.spacing.sm }]}>
                <Icon name="info" size={16} color={theme.colors.info} />
                <AppText variant="caption" color="textSecondary" style={styles.flex}>
                  {t.notes[note]}
                </AppText>
              </View>
            ))}
          </View>
        </Card>
      ) : null}

      {diagnosis && !running && finishedAt ? (
        <Button
          testID="no-internet-share"
          label={t.share}
          variant="secondary"
          onPress={() => Share.share({ message: formatNoInternetReport(diagnosis, facts, s) })}
        />
      ) : null}

      {allGood || diagnosis?.cause === 'https-blocked' || diagnosis?.cause === 'clock' ? (
        <SiteCheck />
      ) : null}
    </ToolFrame>
  );
}

/** "Is it just one website?" — once the internet itself works. */
function SiteCheck() {
  const theme = useTheme();
  const t = useStrings().noInternet.site;
  const [input, setInput] = useState('');
  const [checking, setChecking] = useState(false);
  const [answer, setAnswer] = useState<{ host: string; result: SiteResult } | null>(null);

  const check = async () => {
    if (checking) return;
    setChecking(true);
    setAnswer(null);
    try {
      setAnswer(await checkSite(input));
    } finally {
      setChecking(false);
    }
  };

  return (
    <FormCard>
      <AppText variant="heading">{t.title}</AppText>
      <TextField
        testID="no-internet-site"
        label={t.label}
        value={input}
        onChangeText={setInput}
        placeholder={t.placeholder}
        keyboardType="url"
        onSubmitEditing={check}
      />
      <Button
        testID="no-internet-site-check"
        label={checking ? t.checking : t.check}
        onPress={check}
        busy={checking}
        variant="secondary"
        block
      />
      {answer ? (
        <AppText
          testID="no-internet-site-result"
          variant="body"
          color={answer.result === 'works' ? 'success' : 'warning'}
          style={{ marginTop: theme.spacing.xs }}
        >
          {t.results[answer.result](answer.host)}
        </AppText>
      ) : null}
    </FormCard>
  );
}

const styles = StyleSheet.create({
  detail: {
    fontSize: 12,
  },
  flex: {
    flex: 1,
  },
  marker: {
    alignItems: 'center',
    height: 28,
    justifyContent: 'center',
    width: 28,
  },
  number: {
    minWidth: 20,
  },
  numbered: {
    alignItems: 'flex-start',
    flexDirection: 'row',
  },
  ring: {
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: 2,
    height: 24,
    justifyContent: 'center',
    width: 24,
  },
  row: {
    alignItems: 'center',
    flexDirection: 'row',
  },
});
