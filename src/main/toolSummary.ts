export function summarizeToolArgs(_name: string, input: any): string | undefined {
  if (!input) return undefined
  let obj = input
  if (typeof input === 'string') {
    try {
      obj = JSON.parse(input)
    } catch {
      return oneLine(input, 80)
    }
  }
  if (typeof obj !== 'object') return undefined
  const candidate =
    obj.toolSummary ||
    obj.description ||
    obj.command ||
    obj.CommandLine ||
    obj.file_path ||
    obj.Path ||
    obj.path ||
    obj.pattern ||
    obj.query ||
    obj.url ||
    obj.Prompt
  if (typeof candidate === 'string' && candidate.trim()) {
    return oneLine(candidate.replace(/^"|"$/g, ''), 90)
  }
  const keys = Object.keys(obj)
  if (keys.length === 0) return undefined
  const firstVal = obj[keys[0]]
  if (typeof firstVal === 'string') return `${keys[0]}: ${oneLine(firstVal, 70)}`
  return undefined
}

function oneLine(s: string, max: number): string {
  const clean = s.replace(/\s+/g, ' ').trim()
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean
}
