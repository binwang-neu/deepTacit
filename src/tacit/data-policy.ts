/** Shared local text projection and final outbound inspection. Originals remain local and unchanged. */
export const MASK = '[敏感信息已遮蔽]'
const label = /(?:密码|口令|password|passwd|api[_ -]?key|access[_ -]?token|secret|账号|账户|用户名)\s*[:：=]/i
const opaque = /(?<![\w/-])(?=[A-Za-z\d!@#$%^&*_.+=-]{8,128}(?![\w/-]))(?=[A-Za-z\d!@#$%^&*_.+=-]*[A-Za-z])(?=[A-Za-z\d!@#$%^&*_.+=-]*\d)(?=[A-Za-z\d!@#$%^&*_.+=-]*[!@#$%^&*+=])[A-Za-z\d!@#$%^&*_.+=-]+/g
export interface PolicyEvent { path: string; rule: string }
// Default worksheet A1 locators occur inside paged JSON and Markdown as well as
// structural regionId fields. They are references, not mixed-character passwords.
// Labels and explicitly configured secrets are still checked independently.
function sheetCell(value: string): boolean {
  const match = /^Sheet[1-9]\d{0,3}!([A-Z]{1,3})([1-9]\d{0,6})$/.exec(value)
  if (!match) return false
  const column = [...match[1]!].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0)
  return column <= 16384 && Number(match[2]) <= 1048576
}
// A short uppercase evidence alias assigned to an exact SHA-256 revision is a
// provenance locator. Keep labels and explicitly configured secrets authoritative.
const revisionAssignment = (value: string) => /^[A-Z][A-Z0-9]{0,7}=rev-[a-f0-9]{64}$/.test(value)
// These exact domain-contract labels carry immutable references, not credentials.
// Keep the allowlist closed and the full suffix shape strict. Explicit secrets,
// credential labels and credential fields still take precedence.
export const TEXT_REFERENCE_POLICY = Object.freeze({ schema: 'deeptacit.text-reference-policy.v2',
  revisionAssignmentKeys: ['knowledgeRevisionId', 'materialRevisionId', 'candidateRevisionId', 'requestRevisionId', 'specRevisionId', 'checkRevisionId', 'revisionId'],
  digestAssignmentKeys: ['procedureDigest', 'bundleDigest', 'inputDigest'],
  format: 'Exact key=value only; revision values are rev- followed by 64 lowercase hexadecimal characters; digest values are 64 lowercase hexadecimal characters.',
  credentials: 'Credential labels, credential fields and explicitly configured secrets still take precedence. This describes the deployed validator, not publication or business approval.' })
const domainReferenceAssignment = (value: string) => {
  const match = /^([A-Za-z]+)=(rev-)?([a-f0-9]{64})$/.exec(value)
  return !!match && (match[2] ? TEXT_REFERENCE_POLICY.revisionAssignmentKeys : TEXT_REFERENCE_POLICY.digestAssignmentKeys).includes(match[1]!)
}
const maskOpaque = (value: string) => value.replace(opaque, token => sheetCell(token) || revisionAssignment(token) || domainReferenceAssignment(token) ? token : MASK)
function opaqueProjection(text: string): string {
  const component = (raw: string) => {
    let decoded = raw
    try { decoded = decodeURIComponent(raw.replace(/\+/g, ' ')) } catch { /* Still inspect malformed escapes. */ }
    return maskOpaque(decoded) === decoded ? raw : MASK
  }
  return text.split(/(https?:\/\/[^\s<>"']+)/gi).map((part, index) => {
    if (!(index % 2)) return maskOpaque(part)
    // Inspect URL values separately: separators and percent escapes are URL syntax,
    // not evidence of a mixed-character password. Credential-looking values still mask.
    const hash = part.indexOf('#'), fragment = hash < 0 ? '' : '#' + component(part.slice(hash + 1))
    const head = hash < 0 ? part : part.slice(0, hash), query = head.indexOf('?')
    const path = (query < 0 ? head : head.slice(0, query)).split('/').map(component).join('/')
    if (query < 0) return path + fragment
    return path + '?' + head.slice(query + 1).split('&').map(pair => {
      const at = pair.indexOf('=')
      return at < 0 ? component(pair) : component(pair.slice(0, at)) + '=' + component(pair.slice(at + 1))
    }).join('&') + fragment
  }).join('')
}
// Markdown emphasis is syntax, not password punctuation. Inspect each paired
// span's actual text (including standalone credentials), and inspect everything
// outside it normally. Unpaired asterisks retain the conservative opaque check.
function markdownProjection(text: string, secrets: string[]): string {
  let offset = 0, result = ''
  for (const match of text.matchAll(/\*\*(?=\S)(.+?\S|\S)\*\*/g)) {
    result += opaqueProjection(text.slice(offset, match.index)) + '**' + safeText(match[1]!, secrets) + '**'
    offset = match.index! + match[0].length
  }
  return result + opaqueProjection(text.slice(offset))
}
export function safeText(text: string, secrets: string[] = []): string {
  let previousSensitive = false
  return text.split(/\r?\n/).map(line => {
    const sensitive = label.test(line) || /\bsk-[a-z0-9_-]{12,}|\bbearer\s+\S+/i.test(line)
    const bare = line.trim()
    const continuation = previousSensitive && /^[A-Za-z\d!@#$%^&*_.+=-]{4,128}$/.test(bare)
    previousSensitive = sensitive || continuation || line.includes(MASK)
    if (sensitive || continuation) return MASK
    let safe = line.replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[redacted]@')
      .replace(/([?&](?:access_token|token|password|key|secret)=)[^&#\s]+/gi, '$1[redacted]')
    safe = markdownProjection(safe, secrets)
    // Standalone unlabeled credentials need no keyword. Keep structural hashes/IDs and ordinary file names.
    if (/^(?=.*[a-z])(?=.*\d)[A-Za-z\d_.!@#$%^&*+=-]{8,128}$/i.test(bare)
      && !sheetCell(bare)
      && !revisionAssignment(bare)
      && !domainReferenceAssignment(bare)
      && !/^[a-f\d]{32,128}$|^(?:material|source|run|knowledge|entity|evidence|result|work|matter-context|business-object|investigation)-[\w-]+$|\.(?:docx|xlsx|pdf|png|jpg|jpeg|txt|md|mp4|mov|m4v|webm|mkv|avi|wav|mp3|flac|ogg|mid|midi|musicxml)$/i.test(bare)) safe = MASK
    for (const secret of secrets) if (secret.length >= 4) safe = safe.split(secret).join(MASK)
    return safe
  }).join('\n')
}
export function safeRegions<T extends { text: string }>(regions: T[]): T[] {
  let continuation = false
  return regions.map(region => {
    const original = region.text, text = safeText(original)
    const hidden = continuation && /^[A-Za-z\d!@#$%^&*_.+=-]{4,128}$/.test(original.trim())
    continuation = label.test(original) || original.includes(MASK) || hidden
    return { ...region, text: hidden ? MASK : text }
  })
}
/** Recursively inspect data and tool returns; safe audit records contain paths/rules, never removed values. */
export function outbound<T>(value: T, secrets: string[] = []): { value: T; events: PolicyEvent[] } {
  const events: PolicyEvent[] = []
  const structural = new Set(['id', 'call_id', 'tool_call_id', 'sourceId', 'regionId', 'region_id', 'source_id', 'key', 'relatedKey', 'findingKeys',
    'eventId', 'triggerId', 'trigger_id', 'event_id', 'caseId', 'mandateId', 'budgetId', 'ticketId', 'ticket_id', 'assignmentId', 'sessionId',
    'materialRevisionId', 'materialRevisionIds', 'knowledgeRevisionId', 'knowledgeRevisionIds', 'graphRevisionIds', 'workGraphRevisionIds',
    'traceRevisionId', 'workTraceRevisionId', 'skillRequestRevisionId', 'requestRevisionId', 'lineageId', 'matterId',
    'objectId', 'candidateRevisionId', 'verificationRevisionId', 'revisionId', 'revisionIds', 'causeId', 'inputSnapshot', 'digest',
    'triggerIds', 'sourceIds', 'inputSourceIds', 'componentRevisionIds', 'readReceiptIds', 'evidenceIds', 'candidateRevisionIds',
    'hash', 'sourceHash', 'model', 'role', 'type', 'status', 'name', 'provider', 'encrypted_content'])
  const walk = (item: unknown, path: string, field = ''): unknown => {
    if (typeof item === 'string') {
      if (/^(?:password|passwd|api[_-]?key|access[_-]?token|authorization|secret|密码|口令|账号|账户|用户名)$/i.test(field)) {
        events.push({ path, rule: 'sensitive_field' }); return MASK
      }
      // Versioned domain contracts are protocol identifiers, including JSON Schema
      // constants. Masking them makes valid tool calls impossible to construct.
      const domainSchema = ['schema', 'const', 'enum'].includes(field)
        && /^deeptacit\.[a-z][a-z0-9.-]*\.v[1-9]\d*$/.test(item)
      // Preserve exact method protocol values, not arbitrary credentials in these fields.
      const methodIdentifier = field === 'contractId' && ['advisory-evidence-comparison.v1', 'advisory-task-preparation.v1', 'advisory-gap-resolution.v1'].includes(item)
        || field === 'profile' && item === 'advisory-no-business-tools.v1'
        || field === 'seededFromRevisionId' && /^rev-[a-f0-9]{64}$/.test(item)
      const repairReference = ['trialRevisionId', 'resultRevisionId', 'draftRevisionId', 'specRevisionId', 'checkRevisionId', 'outputProtocolRepairOf', 'repairRequestRevisionId',
        'taskWorkspaceRevisionId', 'workspaceRevisionId', 'artifactRevisionIds', 'sourceSpecRevisionId'].includes(field)
        && /^rev-[a-f0-9]{64}$/.test(item)
      const consumerProtocol = ['consumerProtocol', 'requiredConsumerProtocol'].includes(field) && item === 'deeptacit.consumer-output-contract.v1'
      const mediaLocator = field === 'locator' && /^video-frame:seconds=\d+(?:\.\d{1,3})?$/.test(item)
      // Generated standalone names are exact content-derived protocol locators.
      // Keep this narrower than arbitrary skillName values; configured secrets
      // still reject below, including a secret that resembles a locator.
      const generatedSkillName = field === 'skillName' && /^deeptacit-cap-[a-f0-9]{20}$/.test(item)
      // Feishu image resource identities locate attachments; they do not grant
      // access. Preserve the observed v3 format inside message JSON so an exact
      // evidence page is not changed after its read receipt was recorded.
      const feishuImageIdentity = field === 'image_key'
        && /^img_v3_[a-z0-9]{5}_[a-z0-9]{8}-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{12}$/.test(item)
      const scoreExportMetadata = field === 'filename' && /^deeptacit-guitar-r[1-9]\d*\.(?:md|json|mid|musicxml)$/.test(item)
        || field === 'contentType' && ['text/markdown; charset=utf-8', 'application/json; charset=utf-8',
          'audio/midi', 'application/vnd.recordare.musicxml+xml'].includes(item)
      if (structural.has(field) || domainSchema || field === 'compiler' && /^deeptacit\.skill-compiler\.v[1-9]\d*$/.test(item)
        || methodIdentifier || repairReference || consumerProtocol || mediaLocator || generatedSkillName || feishuImageIdentity || scoreExportMetadata
        || field === 'target' && /^harness@\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/.test(item)
        || field === 'pilot' && item === 'ic-acceptance.v1') {
        if (secrets.some(s => s.length >= 4 && item.includes(s))) throw new Error('模型协议标识含敏感信息，拒绝提交。')
        return item
      }
      // JSON tool/user content must be inspected structurally, otherwise one labelled line could hide the whole JSON.
      if (/^\s*[\[{]/.test(item)) {
        try { return JSON.stringify(walk(JSON.parse(item), path)) } catch { /* Plain text is checked below. */ }
      }
      const safe = safeText(item, secrets)
      if (safe !== item) events.push({ path, rule: 'credential_or_sensitive_text' })
      return safe
    }
    if (Array.isArray(item)) {
      const list = item.map((v, i) => walk(v, path + '[' + i + ']', field))
      // Multi-region records may put a label and its value on different lines/regions.
      if (list.every(v => v && typeof v === 'object' && 'text' in v && typeof v.text === 'string')) {
        return safeRegions(list as { text: string }[]).map((v, i) => {
          if (v.text !== (list[i] as { text: string }).text) events.push({ path: path + '[' + i + '].text', rule: 'credential_continuation' })
          return v
        })
      }
      return list
    }
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([k, v]) => [k, walk(v, path + '.' + k, k)]))
    return item
  }
  return { value: walk(value, '$') as T, events }
}
