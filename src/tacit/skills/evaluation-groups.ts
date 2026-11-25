/** Per-capability gates prevent a strong capability from hiding a weak one. */
export interface ScoredPair { capabilityKey?: string; critical: boolean; scores?: { loaded: boolean; baseline: boolean } }
export function capabilityEvaluationGroups(pairs: ScoredPair[]) {
  const keys = [...new Set(pairs.flatMap(pair => pair.capabilityKey ? [pair.capabilityKey] : []))].sort()
  return keys.map(capabilityKey => {
    const items = pairs.filter(pair => pair.capabilityKey === capabilityKey), assessed = items.filter(pair => pair.scores)
    const critical = items.filter(pair => pair.critical), general = items.filter(pair => !pair.critical)
    const rate = (mode: 'loaded' | 'baseline') => assessed.length ? assessed.filter(pair => pair.scores![mode]).length / assessed.length : null
    const complete = assessed.length === items.length, criticalPassed = critical.length > 0 && critical.every(pair => pair.scores?.loaded)
    const generalRate = general.length ? general.filter(pair => pair.scores?.loaded).length / general.length : null
    const loadedRate = rate('loaded'), baselineRate = rate('baseline')
    const improves = complete && loadedRate !== null && baselineRate !== null && loadedRate > baselineRate
    return { capabilityKey, pairs: items.length, complete, criticalPassed, generalRate, loadedRate, baselineRate, improves,
      thresholdsPassed: complete && criticalPassed && (generalRate === null || generalRate >= .9) && improves }
  })
}
