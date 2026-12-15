import { defineUnimportPreset } from '../utils'

export default defineUnimportPreset({
  from: '@solidjs/web',
  imports: [
    // rendering & ssr
    'clientOnly',
    'httpHeader',
    'httpStatus',
    'hydrate',
    'isDev',
    'isServer',
    'render',
    'renderToStream',
    'renderToString',

    // head
    'useHead',

    // components
    'Dynamic',
    'dynamic',
    'Portal',

    // request & response
    'getRequestEvent',
    'getTraceContext',
    'isHref',
    'isResponseEnvelope',
    'isSafeError',
    'markSafeError',
    'parseCookieHeader',
    'redirect',
    'reload',
    'reportRequestFailure',
    'respond',
    'serializeCookie',

    // types
    ...[
      'JSX',
      'HeadTag',
    ].map(name => ({ name, type: true })),
  ],
})
