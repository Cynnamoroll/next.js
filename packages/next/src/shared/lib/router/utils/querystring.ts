import type { ParsedUrlQuery } from 'querystring'

export function getRenderedSearch(query: ParsedUrlQuery): string {
  // Inlined implementation of querystring.encode, which is not available in
  // the Edge runtime.
  let search = ''
  for (const key in query) {
    const value = query[key]
    if (value == null) continue
    if (Array.isArray(value)) {
      if (value.length === 0) continue
      const encodedKey = encodeURIComponent(key)
      for (let i = 0; i < value.length; i++) {
        const v = value[i]
        search += `${search.length === 0 ? '?' : '&'}${encodedKey}=${encodeURIComponent(typeof v === 'string' ? v : String(v))}`
      }
    } else {
      search += `${search.length === 0 ? '?' : '&'}${encodeURIComponent(key)}=${encodeURIComponent(typeof value === 'string' ? value : String(value))}`
    }
  }

  // The result should match the format of a web URL's `search` property, since
  // this is the format that's stored in the App Router state.
  // TODO: We're a bit inconsistent about this. The x-nextjs-rewritten-query
  // header omits the leading question mark. Should refactor to always do
  // that instead.
  return search
}

export function searchParamsToUrlQuery(
  searchParams: URLSearchParams
): ParsedUrlQuery {
  const query: ParsedUrlQuery = {}
  if (searchParams.size === 0) {
    return query
  }
  searchParams.forEach((value, key) => {
    const existing = query[key]
    if (existing === undefined) {
      query[key] = value
    } else if (Array.isArray(existing)) {
      existing.push(value)
    } else {
      query[key] = [existing, value]
    }
  })
  return query
}

function stringifyUrlQueryParam(param: unknown): string {
  if (typeof param === 'string') {
    return param
  }

  if (
    (typeof param === 'number' && !isNaN(param)) ||
    typeof param === 'boolean'
  ) {
    return String(param)
  } else {
    return ''
  }
}

export function urlQueryToSearchParams(query: ParsedUrlQuery): URLSearchParams {
  const searchParams = new URLSearchParams()
  for (const key in query) {
    if (!Object.prototype.hasOwnProperty.call(query, key)) continue
    const value = query[key]
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        searchParams.append(key, stringifyUrlQueryParam(value[i]))
      }
    } else {
      searchParams.append(key, stringifyUrlQueryParam(value))
    }
  }
  return searchParams
}

export function assign(
  target: URLSearchParams,
  ...searchParamsList: URLSearchParams[]
): URLSearchParams {
  for (const searchParams of searchParamsList) {
    for (const key of searchParams.keys()) {
      target.delete(key)
    }

    for (const [key, value] of searchParams.entries()) {
      target.append(key, value)
    }
  }

  return target
}
