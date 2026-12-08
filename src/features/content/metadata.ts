import { isMap, parseDocument } from 'yaml'

export function updateYaml(source: string, fields: Record<string, string | boolean>) {
  const doc = parseDocument(source)
  if (doc.errors.length) throw new Error(doc.errors[0].message)
  if (doc.contents === null) doc.set('title', null)
  if (!isMap(doc.contents)) throw new Error('Front Matter 必须是 YAML 映射')
  for (const [key, value] of Object.entries(fields)) {
    if (value === '' || value === false) doc.delete(key)
    else doc.set(key, value)
  }
  return doc.toString({ lineWidth: 0 })
}

export function filterEntries<T extends { title: string; path: string; directory: string; labels: string[] }>(
  entries: T[], directory: string, query: string, tags: Record<string, string>,
) {
  const search = query.trim().toLocaleLowerCase()
  return entries.filter(item => (!directory || item.directory === directory || item.directory.startsWith(directory + '/')) &&
    (!search || [item.title, item.path, ...item.labels.flatMap(tag => [tag, tags[tag] ?? ''])].some(value => value.toLocaleLowerCase().includes(search))))
}
