/** Local guidance only: never submits, ranks by text similarity, or changes server authorization. */
export function attachSkillCompilation(document: Document): () => void {
  const releases = Array.from(document.querySelectorAll<HTMLFormElement>('form[data-work-skill-form]')).map(form => {
    const cards = Array.from(form.querySelectorAll<HTMLElement>('[data-skill-knowledge]'))
    const entries = cards.map(card => ({ card, input: card.querySelector<HTMLInputElement>('input[name="knowledgeRevisionIds"]')!,
      traces: JSON.parse(card.dataset.skillTraces ?? '[]') as string[] }))
    const filter = form.querySelector<HTMLSelectElement>('[data-skill-trace-filter]')
    const summary = form.querySelector<HTMLElement>('[data-skill-selection-summary]'), warning = form.querySelector<HTMLElement>('[data-skill-scope-warning]')
    const enabled = entries.filter(e => !e.input.disabled), required = enabled[0]?.input
    const previousFilter = filter?.disabled
    if (filter) filter.disabled = false
    const update = () => {
      const selected = entries.filter(e => e.input.checked && !e.input.disabled)
      required?.setCustomValidity(selected.length ? '' : '请至少选择一条与本次目标相符的依据。')
      const traces = new Set(selected.flatMap(e => e.traces))
      const pack = form.querySelector<HTMLSelectElement>('[name="outputMode"]')?.value === 'pack'
      if (summary) summary.textContent = selected.length ? '已选 ' + selected.length + ' 条依据，关联 ' + traces.size + ' 条业务轨迹。' + (pack ? '将按工作能力编制能力包，数量不预设。' : '将编制单个 Skill。') : '尚未选择依据；请核对支持的行为与本次目标，再选择适用规则。'
      if (warning) {
        warning.hidden = traces.size < 2
        warning.textContent = traces.size < 2 ? '' : '所选依据涉及不同业务轨迹。请核对阶段、批次和适用条件；有关联不表示属于同一次验收，也不表示可以合并规则。'
      }
    }
    const changed = (event: Event) => {
      if (event.target === filter) for (const entry of entries) {
        const visible = !filter!.value || entry.traces.includes(filter!.value)
        entry.card.hidden = !visible
        if (!visible) entry.input.checked = false
      }
      update()
    }
    const reset = () => { queueMicrotask(update) }
    form.addEventListener('change', changed); form.addEventListener('reset', reset)
    update()
    return () => {
      form.removeEventListener('change', changed); form.removeEventListener('reset', reset)
      required?.setCustomValidity('')
      if (filter) filter.disabled = previousFilter ?? true
      for (const entry of entries) entry.card.hidden = false
    }
  })
  return () => { for (const release of releases) release() }
}
