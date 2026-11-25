/**
 * Deployment settings view shared between the panel Settings tab and the DSH Plugin Manager config page.
 * Edits host-level plugin configuration limits through DSH `ConfigForm` when writable.
 */
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ConfigPageForm } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { LIMITS } from '../limits.ts'
import { MODEL_TIMEOUT_SECONDS, modelTimeoutSeconds } from '../tacit/model-timeout.ts'
import { usePoll, type OperationsView, type SetupView } from './api.ts'
import { InfoTip, Input } from './controls.tsx'
import { SaveBar, useDraft } from './draft.tsx'
import { PanelProvider, usePanel, usePanelData } from './provider.tsx'
import { Field, Fields } from './settings-kit.tsx'
import { setupText, type T } from './text.ts'
import { CheckSetupButton, Hint, KeyValues, Section, SetupMessage } from './widgets.tsx'

export type DeploymentForm = ConfigPageForm | undefined
type Op = Parameters<ConfigPageForm['mutate']>[0][number]

const MACHINE_LIMITS = ['promptMaxChars', 'admissionContextMaxPages', 'admissionContextTimeoutMs'] as const
const RESTART_FIELDS = ['modelProvider', 'modelCredentialRef', 'model', 'modelApiBase', 'modelProtocol', 'modelSupportsImages',
  'operatorPrincipalId', 'operatorPrincipalLabel', 'operatorRoles'] as const
const ROLES = ['viewer', 'operator', 'approver', 'admin'] as const
const ROLE_LABELS = { viewer: 'deploymentRoleViewer', operator: 'deploymentRoleOperator', approver: 'deploymentRoleApprover',
  admin: 'deploymentRoleAdmin' } as const
type Role = typeof ROLES[number]
type Values = Record<typeof MACHINE_LIMITS[number], string> & {
  modelProvider: 'deepseek' | 'xai' | 'compatible' | 'trustedtunnel'; modelCredentialRef: string; model: string; modelApiBase: string
  modelProtocol: 'chat' | 'responses'; modelSupportsImages: boolean; modelTimeoutSeconds: string
  operatorPrincipalId: string; operatorPrincipalLabel: string; operatorRoles: Role[]
}
const text = (value: unknown): string => typeof value === 'string' || typeof value === 'number' ? String(value) : ''
function valuesOf(values: object | undefined, machine: SetupView['machine']): Values {
  const source = values as Record<string, unknown> | undefined
  const choice = <T extends string>(key: string, allowed: readonly T[], fallback: T): T =>
    allowed.includes(source?.[key] as T) ? source?.[key] as T : fallback
  const roles = Array.isArray(source?.operatorRoles) && source.operatorRoles.every(role => ROLES.includes(role as Role))
    ? source.operatorRoles as Role[] : [...machine.access.roles]
  return {
    promptMaxChars: text(source?.promptMaxChars ?? machine.promptMaxChars),
    admissionContextMaxPages: text(source?.admissionContextMaxPages ?? machine.admissionContextMaxPages),
    admissionContextTimeoutMs: text(source?.admissionContextTimeoutMs ?? machine.admissionContextTimeoutMs),
    modelProvider: choice('modelProvider', ['deepseek', 'xai', 'compatible', 'trustedtunnel'], machine.model.provider),
    modelCredentialRef: text(source?.modelCredentialRef ?? machine.model.credentialRef),
    model: text(source?.model ?? machine.model.model), modelApiBase: text(source?.modelApiBase ?? machine.model.apiBase),
    modelProtocol: choice('modelProtocol', ['chat', 'responses'], machine.model.protocol),
    modelSupportsImages: typeof source?.modelSupportsImages === 'boolean' ? source.modelSupportsImages : machine.model.supportsImages,
    modelTimeoutSeconds: text(source?.modelTimeoutSeconds ?? (machine.model.timeoutMs ?? MODEL_TIMEOUT_SECONDS.default * 1000) / 1000),
    operatorPrincipalId: text(source?.operatorPrincipalId ?? machine.access.principalId),
    operatorPrincipalLabel: text(source?.operatorPrincipalLabel ?? machine.access.principalLabel), operatorRoles: roles,
  }
}

export function usePageForm(form: ConfigForm<Record<string, unknown>> | undefined): DeploymentForm {
  const subscribe = useCallback((listener: () => void) => form ? form.subscribe(listener) : () => {}, [form])
  const state = useSyncExternalStore(subscribe, () => form?.getSnapshot())
  return useMemo(() => form && state ? { state, mutate: form.mutate.bind(form) } : undefined, [form, state])
}

function OperationsSections({ operations, error }: { operations?: OperationsView | null; error?: Error }) {
  const { t } = usePanel()
  if (operations === undefined && !error) return null
  if (!operations) return <Section title={t('deploymentData')}><p className={error ? 'dt-error' : 'dt-hint'} role="status">
    {t('deploymentOperationsUnavailable')}</p></Section>
  const { model, access, data } = operations
  const schema = (value: { current: number; expected: number }) => t('deploymentSchemaValue', value)
  const migration = t('deploymentMigrationValue', { from: data.migration.from, to: data.migration.to,
    backup: t(data.migration.backupCreated ? 'deploymentBackupCreated' : 'deploymentBackupNotNeeded') })
  const latest = data.backups.latest ?? t('deploymentNoBackups')
  return <>
    <Section title={t('deploymentModel')} hint={t('deploymentModelHint')}>
      <KeyValues rows={[[t('deploymentProvider'), model.provider], [t('deploymentModelName'), model.model],
        [t('deploymentProtocol'), model.protocol], [t('deploymentApiBase'), model.apiBase],
        ...(model.contextWindow ? [[t('deploymentContextWindow'), String(model.contextWindow)] as [string, string]] : []),
        ...(model.maxOutputTokens ? [[t('deploymentOutputLimit'), String(model.maxOutputTokens)] as [string, string]] : []),
        ...(model.reasoningEffort ? [[t('deploymentReasoning'), model.reasoningEffort] as [string, string]] : []),
        ...(model.videoInput ? [[t('deploymentVideo'), t('deploymentVideoFrames')] as [string, string]] : []),
        [t('deploymentImages'), t(model.supportsImages ? 'yes' : 'no')],
        [t('deploymentModelTimeout'), model.timeoutMs === 0 || model.timeoutMs === undefined && MODEL_TIMEOUT_SECONDS.default === 0
          ? t('deploymentModelTimeoutDisabled') : t('deploymentModelTimeoutValue', { seconds: (model.timeoutMs ?? MODEL_TIMEOUT_SECONDS.default * 1000) / 1000 })],
        [t('deploymentCredentialRef'), <span className="dt-mono">{model.credential.reference}</span>],
        [t('deploymentCredentialStatus'), t(`deploymentCredential.${model.credential.state}`)],
        ...(model.readiness ? [[t('deploymentProviderReadiness'), t(`deploymentReadiness.${model.readiness.state}`)] as [string, string],
          ...(model.readiness.reason ? [[t('deploymentProviderWaitReason'), model.readiness.reason] as [string, string]] : [])] : [])]} />
    </Section>
    <Section title={t('deploymentAccess')} hint={t('deploymentAccessHint')}>
      <KeyValues rows={[[t('deploymentPrincipal'), `${access.principalLabel} (${access.principalId})`],
        [t('deploymentAuthenticator'), access.authenticator], [t('deploymentAssurance'), access.assurance],
        [t('deploymentRolesConfigured'), access.configuredRoles.join(', ')],
        [t('deploymentRolesEffective'), access.effectiveRoles.join(', ')]]} />
    </Section>
    <Section title={t('deploymentData')} hint={t('deploymentDataHint')}>
      <KeyValues rows={[[t('deploymentStateSource'), t(`deploymentStateSource.${data.source}`)],
        [t('deploymentOwnership'), t(`deploymentOwnership.${data.ownership}`)],
        [t('deploymentDatabase'), t(data.databaseExists ? 'yes' : 'no')],
        [t('deploymentSchemaDomain'), schema(data.schemas.domain)], [t('deploymentSchemaSkills'), schema(data.schemas.skills)],
        [t('deploymentMigration'), migration],
        [t('deploymentBackups'), t('deploymentBackupsValue', { count: data.backups.count, latest })],
        [t('deploymentRetention'), t('deploymentRetentionValue')]]} />
      {data.migration.backupFile && <p className="dt-hint dt-mono">{data.migration.backupFile}</p>}
    </Section>
    <Section title={t('deploymentOperations')} hint={t('deploymentOperationsHint')}>
      <KeyValues rows={[[t('deploymentStatusCommand'), <code>deeptacit-data status</code>],
        [t('deploymentExportCommand'), <code>deeptacit-data export --target /absolute/new.sqlite</code>]]} />
      <Hint>{t('deploymentCliProfileHint')}</Hint>
    </Section>
  </>
}

/** Deployment configuration form; falls back to read-only display when DSH config forms are unavailable or read-only. */
export function DeploymentPage({ setup, form, accounts: showAccounts }: { setup: SetupView; form: DeploymentForm; accounts?: boolean }) {
  const { t, notify, call } = usePanel()
  const { data: operations, error: operationsError } = usePoll(() => call('GET operations'), [call], 10_000)
  const snapshot = form?.state
  const editable = snapshot?.status === 'ready' && snapshot.writable
  // Pass `revision` only while DSH serves writable values so a draft started before `ready` rebases once writable.
  const draft = useDraft({ saved: valuesOf(editable ? snapshot.value : undefined, setup.machine),
    revision: editable ? snapshot.revision : undefined, reload: async () => {},
    save: async (value, revision, base) => {
      const limits: Op[] = MACHINE_LIMITS.filter(key => value[key].trim() !== base[key].trim())
        .map(key => value[key].trim() ? { op: 'set', path: [key], value: Number(value[key]) } : { op: 'unset', path: [key] })
      if (value.modelTimeoutSeconds !== base.modelTimeoutSeconds) {
        let seconds: number
        try { seconds = modelTimeoutSeconds(value.modelTimeoutSeconds.trim() ? Number(value.modelTimeoutSeconds) : NaN) }
        catch { throw new Error(t('deploymentModelTimeoutInvalid')) }
        limits.push({ op: 'set', path: ['modelTimeoutSeconds'], value: seconds })
      }
      const changed = RESTART_FIELDS.filter(key => JSON.stringify(value[key]) !== JSON.stringify(base[key]))
      // Both native settings and Plugin Manager ConfigPageForm use settings.mutate, which permits only volatile fields.
      if (changed.length) throw new Error(t('deploymentRestartFieldsReadOnly'))
      if (!form || !await form.mutate(limits, revision)) throw new Error(t('deploymentRefused'))
      notify(t('saved'))
      return { revision: revision + 1, restarting: false }
    } })
  const accounts = setup.accounts
  // Remote browsers (`memory` mode) are read-only; `unavailable` indicates `dsh-superagent` is still starting.
  const readOnlyHint = !form ? t('deploymentNoForms') : snapshot?.mode === 'memory' ? t('deploymentReadOnly')
    : snapshot?.status === 'loading' ? t('loading') : snapshot?.status === 'unavailable' ? t('deploymentUnavailable')
    : !editable ? t('deploymentReadOnly') : undefined
  const set = <K extends keyof Values>(key: K, value: Values[K]) => draft.edit({ ...draft.value, [key]: value })
  const limit = (key: typeof MACHINE_LIMITS[number], label: string) => <Field label={label}>
    <Input type="number" min={LIMITS[key].min} max={LIMITS[key].max} step={1} value={draft.value[key]} disabled={!editable}
      onChange={event => set(key, event.target.value)} />
  </Field>
  const input = (key: 'modelCredentialRef' | 'model' | 'modelApiBase' | 'operatorPrincipalId' | 'operatorPrincipalLabel', label: string) =>
    <Field label={label}><Input value={draft.value[key]} disabled onChange={event => set(key, event.target.value)} /></Field>
  const feishu = accounts?.feishu ? accounts.feishu.name || accounts.feishu.botId
    : setup.feishuProblem ? setupText(t, setup.feishuProblem) : t('deploymentFeishuNone')
  return <form className="dt-form" onSubmit={event => { void draft.submit(event) }}>
    <Fields disabled={draft.busy}>
      <Hint>{t('deploymentIntro')}</Hint>
      {setup.problem && <div className="dt-row-buttons">
        <p className="dt-error" role="status"><SetupMessage problem={setup.problem} lead /></p><CheckSetupButton />
      </div>}
      {showAccounts && <Section title={t('deploymentDerived')} hint={t('deploymentDerivedHint')}>
        <KeyValues rows={[[t('deploymentRepository'), accounts?.repository ?? '—'],
          [t('deploymentAgent'), accounts ? `@${accounts.agent}` : '—'], [t('deploymentFeishu'), feishu]]} />
        <Hint>{t('deploymentAccountsWhere')}</Hint>
      </Section>}
      <Section title={t('deploymentMachine')}>
        {readOnlyHint && <Hint>{readOnlyHint}</Hint>}
        <div className="dt-field">
          <span className="dt-field-head">{t('deploymentStateDir')}<InfoTip text={t('deploymentStateDirHint')} /></span>
          <span className="dt-mono">{setup.machine.stateDir}</span>
        </div>
      </Section>
      <Section title={t('deploymentConfiguration')}>
        <Hint>{t('deploymentConfigurationHint')}</Hint>
        <Field label={t('deploymentProvider')}><select className="dt-select" value={draft.value.modelProvider} disabled
          onChange={event => set('modelProvider', event.target.value as Values['modelProvider'])}>
          <option value="deepseek">deepseek</option><option value="xai">xai</option><option value="compatible">compatible</option><option value="trustedtunnel">trustedtunnel</option>
        </select></Field>
        {input('modelCredentialRef', t('deploymentCredentialRef'))}
        {input('model', t('deploymentModelName'))}
        {input('modelApiBase', t('deploymentApiBase'))}
        <Field label={t('deploymentProtocol')}><select className="dt-select" value={draft.value.modelProtocol} disabled
          onChange={event => set('modelProtocol', event.target.value as Values['modelProtocol'])}>
          <option value="chat">chat</option><option value="responses">responses</option>
        </select></Field>
        <Field label={t('deploymentImages')}><label><input type="checkbox" checked={draft.value.modelSupportsImages} disabled
          onChange={event => set('modelSupportsImages', event.target.checked)} /> {t('deploymentImages')}</label></Field>
        {input('operatorPrincipalId', t('deploymentPrincipalId'))}
        {input('operatorPrincipalLabel', t('deploymentPrincipalLabel'))}
        <Field label={t('deploymentRolesConfigured')}><div className="dt-row-buttons">{ROLES.map(role => <label key={role}>
          <input type="checkbox" checked={draft.value.operatorRoles.includes(role)} disabled onChange={event => set('operatorRoles',
            event.target.checked ? [...draft.value.operatorRoles, role] : draft.value.operatorRoles.filter(item => item !== role))} />
          {' '}{t(ROLE_LABELS[role])}
        </label>)}</div></Field>
      </Section>
      <OperationsSections operations={operations} error={operationsError} />
      <Section title={t('deploymentLimits')} hint={t('deploymentLimitsHint')}>
        {limit('promptMaxChars', t('deploymentPromptMaxChars'))}
        {limit('admissionContextMaxPages', t('deploymentContextPages'))}
        {limit('admissionContextTimeoutMs', t('deploymentContextTimeout'))}
        <Field label={t('deploymentModelTimeout')} note={t('deploymentModelTimeoutHint')}><Input type="number" min={0} max={MODEL_TIMEOUT_SECONDS.max} step={1}
          required value={draft.value.modelTimeoutSeconds} disabled={!editable} onChange={event => set('modelTimeoutSeconds', event.target.value)} /></Field>
      </Section>
    </Fields>
    {editable && <SaveBar {...draft} onDiscard={draft.discard} />}
  </form>
}

/** Plugin Manager config page; includes derived repository and accounts because Source settings live in the main panel. */
function PluginPage({ form }: { form: DeploymentForm }) {
  const { t } = usePanel()
  const { state, error } = usePanelData()
  return <div className="dt-embedded">
    {state ? <DeploymentPage setup={state.setup} form={form} accounts />
      : error ? <p className="dt-error" role="alert">{error.message}</p> : <p className="dt-hint">{t('loading')}</p>}
  </div>
}
/** DSH Plugin Manager config view entry; renders nothing in `summary` mode because DSH displays the package description. */
export function PluginConfig({ t, view, form }: { t: T; view: 'page' | 'summary'; form: DeploymentForm }) {
  return view === 'page' ? <PanelProvider t={t} interval={10_000}><PluginPage form={form} /></PanelProvider> : null
}
