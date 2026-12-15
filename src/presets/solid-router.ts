import { defineUnimportPreset } from '../utils'

export default defineUnimportPreset({
  from: '@solidjs/router',
  imports: [
    // route definition & preloading
    'defineRoute',
    'eagerPreload',
    'intentPreload',
    'pendingLinks',
    'tapPreload',
    'viewportPreload',

    // navigation primitives
    'useBeforeLeave',
    'useHref',
    'useInRouter',
    'useIsRouting',
    'useLinkState',
    'useLocation',
    'useMatch',
    'useNavigate',
    'useParams',
    'usePreloadRoute',
    'useResolvedPath',
    'useRouteMatches',
    'useSearchParams',

    // data api
    'formAction',
    'liveQuery',
    'query',
    'revalidate',
    'useSubmissions',

    // types
    ...[
      'NavigateOptions',
      'RouteDefinition',
      'RouteProps',
    ].map(name => ({ name, type: true })),
  ],
})
