import {
  DynamicHoleKind,
  PreludeState,
  createDynamicValidationState,
  createInstantValidationState,
  getDisallowedReasonsInStaticRoute,
  getNavigationDisallowedDynamicReasons,
  getStaticShellDisallowedDynamicReasons,
  hasDynamicMetadataInStaticShell,
  throwIfDisallowedDynamic,
  trackAllowedDynamicAccess,
  trackDynamicAccessInStaticRoute,
  trackDynamicHoleInNavigation,
  trackDynamicHoleInStaticShell,
  trackThrownErrorInNavigation,
  type ErrorInfoWithComponentStack,
} from './dynamic-rendering-validation'
import { createDynamicTrackingState } from './dynamic-rendering'
import { StaticGenBailoutError } from '../../client/components/static-generation-bailout'
import {
  METADATA_BOUNDARY_NAME,
  OUTLET_BOUNDARY_NAME,
  ROOT_LAYOUT_BOUNDARY_NAME,
  VIEWPORT_BOUNDARY_NAME,
} from '../../lib/framework/boundary-constants'
import { INSTANT_VALIDATION_BOUNDARY_NAME } from './instant-validation/boundary-constants'
import { InstantValidationError } from './instant-validation/instant-validation-error'
import type { ValidationBoundaryTracking } from './instant-validation/boundary-tracking'
import type { WorkStore } from './work-async-storage.external'

function createMockWorkStore(route = '/test'): WorkStore {
  return { route } as WorkStore
}

function createCountedErrorInfo(componentStack: string | null | undefined): {
  errorInfo: ErrorInfoWithComponentStack
  getReadCount: () => number
} {
  let reads = 0
  const errorInfo: ErrorInfoWithComponentStack = {}
  Object.defineProperty(errorInfo, 'componentStack', {
    configurable: true,
    enumerable: true,
    get() {
      reads += 1
      return componentStack
    },
  })
  return {
    errorInfo,
    getReadCount: () => reads,
  }
}

const SUSPENSE_BODY_STACK = `
    at DynamicChild (<anonymous>)
    at Suspense (<anonymous>)
    at body (<anonymous>)
    at html (<anonymous>)
    at ${ROOT_LAYOUT_BOUNDARY_NAME} (<anonymous>)`

const SUSPENSE_ABOVE_BODY_STACK = `
    at DynamicChild (<anonymous>)
    at Suspense (<anonymous>)
    at ${ROOT_LAYOUT_BOUNDARY_NAME} (<anonymous>)`

const UNGUARDED_BODY_STACK = `
    at DynamicChild (<anonymous>)
    at main (<anonymous>)
    at body (<anonymous>)
    at ${ROOT_LAYOUT_BOUNDARY_NAME} (<anonymous>)`

const METADATA_STACK = `
    at Metadata (<anonymous>)
    at Suspense (<anonymous>)
    at div (<anonymous>)
    at ${METADATA_BOUNDARY_NAME} (<anonymous>)`

const VIEWPORT_STACK = `
    at Viewport (<anonymous>)
    at ${VIEWPORT_BOUNDARY_NAME} (<anonymous>)`

const OUTLET_WITH_SUSPENSE_ABOVE_BODY_STACK = `
    at ${OUTLET_BOUNDARY_NAME} (<anonymous>)
    at Suspense (<anonymous>)
    at ${ROOT_LAYOUT_BOUNDARY_NAME} (<anonymous>)`

const NAV_GUARDED_STACK = `
    at DynamicChild (<anonymous>)
    at Suspense (<anonymous>)
    at ${INSTANT_VALIDATION_BOUNDARY_NAME} (<anonymous>)`

const NAV_UNGUARDED_STACK = `
    at DynamicChild (<anonymous>)
    at ${INSTANT_VALIDATION_BOUNDARY_NAME} (<anonymous>)
    at Suspense (<anonymous>)`

const NAV_OUTSIDE_BOUNDARY_STACK = `
    at SharedLayoutChild (<anonymous>)
    at body (<anonymous>)`

describe('dynamic-rendering-validation lazy componentStack evaluation', () => {
  let consoleErrorSpy: jest.SpyInstance

  beforeEach(() => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    consoleErrorSpy.mockRestore()
  })

  describe('trackAllowedDynamicAccess + throwIfDisallowedDynamic', () => {
    it('does not read componentStack at all for a complete prelude when metadata resolved statically', () => {
      const workStore = createMockWorkStore('/[slug]')
      const serverDynamic = createDynamicTrackingState(false)
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createDynamicValidationState(true)

      const holes = Array.from({ length: 5 }, () =>
        createCountedErrorInfo(SUSPENSE_BODY_STACK)
      )

      for (const hole of holes) {
        trackAllowedDynamicAccess(
          new Error('interrupted'),
          workStore,
          hole.errorInfo,
          validation,
          clientDynamic
        )
      }

      expect(holes.map((h) => h.getReadCount())).toEqual([0, 0, 0, 0, 0])

      expect(() =>
        throwIfDisallowedDynamic(
          workStore,
          PreludeState.Full,
          validation,
          serverDynamic,
          false
        )
      ).not.toThrow()

      expect(hasDynamicMetadataInStaticShell(validation)).toBe(false)
      expect(holes.map((h) => h.getReadCount())).toEqual([0, 0, 0, 0, 0])
      expect(validation.pendingDynamicAccesses).toHaveLength(0)
    })

    it('reads only the first Suspense hole during throwIfDisallowedDynamic and resumes lazily for hasDynamicMetadataInStaticShell', () => {
      const workStore = createMockWorkStore('/page')
      const serverDynamic = createDynamicTrackingState(false)
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createDynamicValidationState(false)

      const holes = [
        createCountedErrorInfo(SUSPENSE_BODY_STACK),
        createCountedErrorInfo(SUSPENSE_BODY_STACK),
        createCountedErrorInfo(SUSPENSE_BODY_STACK),
        createCountedErrorInfo(METADATA_STACK),
        createCountedErrorInfo(SUSPENSE_BODY_STACK),
      ]

      for (const hole of holes) {
        trackAllowedDynamicAccess(
          new Error('interrupted'),
          workStore,
          hole.errorInfo,
          validation,
          clientDynamic
        )
      }

      expect(holes.map((h) => h.getReadCount())).toEqual([0, 0, 0, 0, 0])

      expect(() =>
        throwIfDisallowedDynamic(
          workStore,
          PreludeState.Full,
          validation,
          serverDynamic,
          false
        )
      ).not.toThrow()

      // Only the first Suspense hole was needed to settle hasAllowedDynamic.
      expect(holes.map((h) => h.getReadCount())).toEqual([1, 0, 0, 0, 0])

      // Checking dynamic metadata resumes from index 1, stops at the metadata hole,
      // and never re-reads index 0 or reads index 4.
      expect(hasDynamicMetadataInStaticShell(validation)).toBe(true)
      expect(holes.map((h) => h.getReadCount())).toEqual([1, 1, 1, 1, 0])
      expect(validation.pendingDynamicAccesses).toHaveLength(0)
    })

    it('stops after metadata and the first Suspense hole when dynamic metadata precedes body holes', () => {
      const workStore = createMockWorkStore('/dynamic-metadata')
      const serverDynamic = createDynamicTrackingState(false)
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createDynamicValidationState(false)

      const holes = [
        createCountedErrorInfo(METADATA_STACK),
        createCountedErrorInfo(SUSPENSE_BODY_STACK),
        createCountedErrorInfo(SUSPENSE_BODY_STACK),
        createCountedErrorInfo(SUSPENSE_BODY_STACK),
        createCountedErrorInfo(SUSPENSE_BODY_STACK),
      ]

      for (const hole of holes) {
        trackAllowedDynamicAccess(
          new Error('interrupted'),
          workStore,
          hole.errorInfo,
          validation,
          clientDynamic
        )
      }

      expect(() =>
        throwIfDisallowedDynamic(
          workStore,
          PreludeState.Full,
          validation,
          serverDynamic,
          false
        )
      ).not.toThrow()

      expect(hasDynamicMetadataInStaticShell(validation)).toBe(true)
      expect(holes.map((h) => h.getReadCount())).toEqual([1, 1, 0, 0, 0])
      expect(validation.pendingDynamicAccesses).toHaveLength(0)
    })

    it('throws for disallowed dynamic metadata even when outlet has Suspense above body or allowEmptyStaticShell is true', () => {
      const workStore = createMockWorkStore('/meta-only')
      const serverDynamic = createDynamicTrackingState(false)
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createDynamicValidationState(false)

      const outlet = createCountedErrorInfo(
        OUTLET_WITH_SUSPENSE_ABOVE_BODY_STACK
      )
      const metadata = createCountedErrorInfo(METADATA_STACK)

      trackAllowedDynamicAccess(
        new Error('interrupted'),
        workStore,
        outlet.errorInfo,
        validation,
        clientDynamic
      )
      trackAllowedDynamicAccess(
        new Error('interrupted'),
        workStore,
        metadata.errorInfo,
        validation,
        clientDynamic
      )

      expect(() =>
        throwIfDisallowedDynamic(
          workStore,
          PreludeState.Full,
          validation,
          serverDynamic,
          true
        )
      ).toThrow(StaticGenBailoutError)

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'Route "/meta-only": Next.js encountered uncached or runtime data in `generateMetadata()`'
        )
      )
      expect(validation.hasSuspenseAboveBody).toBe(true)
      expect(validation.hasAllowedDynamic).toBe(false)
      expect(validation.pendingDynamicAccesses).toHaveLength(0)
    })

    it('skips all componentStack reads when prelude is empty and allowEmptyStaticShell is true', () => {
      const workStore = createMockWorkStore('/fallback')
      const serverDynamic = createDynamicTrackingState(false)
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createDynamicValidationState(false)

      const holes = [
        createCountedErrorInfo(UNGUARDED_BODY_STACK),
        createCountedErrorInfo(VIEWPORT_STACK),
      ]
      for (const hole of holes) {
        trackAllowedDynamicAccess(
          new Error('interrupted'),
          workStore,
          hole.errorInfo,
          validation,
          clientDynamic
        )
      }

      expect(() =>
        throwIfDisallowedDynamic(
          workStore,
          PreludeState.Empty,
          validation,
          serverDynamic,
          true
        )
      ).not.toThrow()

      expect(holes.map((h) => h.getReadCount())).toEqual([0, 0])
      expect(validation.pendingDynamicAccesses).toHaveLength(0)
    })

    it('stops early on Suspense above root layout when prelude is empty', () => {
      const workStore = createMockWorkStore('/empty-opt-in')
      const serverDynamic = createDynamicTrackingState(false)
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createDynamicValidationState(false)

      const holes = [
        createCountedErrorInfo(SUSPENSE_ABOVE_BODY_STACK),
        createCountedErrorInfo(UNGUARDED_BODY_STACK),
        createCountedErrorInfo(VIEWPORT_STACK),
      ]
      for (const hole of holes) {
        trackAllowedDynamicAccess(
          new Error('interrupted'),
          workStore,
          hole.errorInfo,
          validation,
          clientDynamic
        )
      }

      expect(() =>
        throwIfDisallowedDynamic(
          workStore,
          PreludeState.Empty,
          validation,
          serverDynamic,
          false
        )
      ).not.toThrow()

      expect(holes.map((h) => h.getReadCount())).toEqual([1, 0, 0])
      expect(validation.pendingDynamicAccesses).toHaveLength(0)
    })

    it('surfaces unguarded body holes with exact component stacks when prelude is empty', () => {
      const workStore = createMockWorkStore('/blocked')
      const serverDynamic = createDynamicTrackingState(false)
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createDynamicValidationState(false)

      const hole = createCountedErrorInfo(UNGUARDED_BODY_STACK)
      trackAllowedDynamicAccess(
        new Error('interrupted'),
        workStore,
        hole.errorInfo,
        validation,
        clientDynamic
      )

      expect(() =>
        throwIfDisallowedDynamic(
          workStore,
          PreludeState.Empty,
          validation,
          serverDynamic,
          false
        )
      ).toThrow(StaticGenBailoutError)

      expect(hole.getReadCount()).toBe(1)
      const loggedError = consoleErrorSpy.mock.calls[0]?.[0] as Error
      expect(loggedError).toBeInstanceOf(Error)
      expect(loggedError.message).toContain('Route "/blocked"')
      expect(loggedError.stack).toContain('at DynamicChild (<anonymous>)')
      expect(validation.pendingDynamicAccesses).toHaveLength(0)
    })

    it('surfaces dynamic viewport error when prelude is empty without Suspense above body', () => {
      const workStore = createMockWorkStore('/viewport')
      const serverDynamic = createDynamicTrackingState(false)
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createDynamicValidationState(false)

      const hole = createCountedErrorInfo(VIEWPORT_STACK)
      trackAllowedDynamicAccess(
        new Error('interrupted'),
        workStore,
        hole.errorInfo,
        validation,
        clientDynamic
      )

      expect(() =>
        throwIfDisallowedDynamic(
          workStore,
          PreludeState.Empty,
          validation,
          serverDynamic,
          false
        )
      ).toThrow(StaticGenBailoutError)

      expect(hole.getReadCount()).toBe(1)
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'Route "/viewport": Next.js encountered uncached or runtime data in `generateViewport()`'
        )
      )
    })

    it('skips componentStack reads when server sync dynamic IO already failed', () => {
      const workStore = createMockWorkStore('/sync-io')
      const serverDynamic = createDynamicTrackingState(false)
      serverDynamic.syncDynamicErrorWithStack = new Error('sync server error')
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createDynamicValidationState(false)

      const hole = createCountedErrorInfo(UNGUARDED_BODY_STACK)
      trackAllowedDynamicAccess(
        new Error('interrupted'),
        workStore,
        hole.errorInfo,
        validation,
        clientDynamic
      )

      expect(() =>
        throwIfDisallowedDynamic(
          workStore,
          PreludeState.Empty,
          validation,
          serverDynamic,
          false
        )
      ).toThrow(StaticGenBailoutError)

      expect(hole.getReadCount()).toBe(0)
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        serverDynamic.syncDynamicErrorWithStack
      )
      expect(validation.pendingDynamicAccesses).toHaveLength(0)
    })

    it('captures pending client sync dynamic error synchronously before microtask flip', () => {
      const workStore = createMockWorkStore('/client-sync')
      const serverDynamic = createDynamicTrackingState(false)
      const clientDynamic = createDynamicTrackingState(false)
      const syncErr = new Error('client sync Date.now()')
      clientDynamic.syncDynamicErrorWithStack = syncErr
      const validation = createDynamicValidationState(false)

      const firstHole = createCountedErrorInfo(UNGUARDED_BODY_STACK)
      trackAllowedDynamicAccess(
        new Error('interrupted'),
        workStore,
        firstHole.errorInfo,
        validation,
        clientDynamic
      )

      // Simulate the microtask scheduled by abortOnSynchronousPlatformIOAccess
      // completing before validation runs.
      clientDynamic.syncDynamicErrorWithStackPostMicrotask = true

      const secondHole = createCountedErrorInfo(UNGUARDED_BODY_STACK)
      trackAllowedDynamicAccess(
        new Error('interrupted'),
        workStore,
        secondHole.errorInfo,
        validation,
        clientDynamic
      )

      expect(() =>
        throwIfDisallowedDynamic(
          workStore,
          PreludeState.Empty,
          validation,
          serverDynamic,
          false
        )
      ).toThrow(StaticGenBailoutError)

      expect(validation.dynamicErrors).toHaveLength(2)
      expect(validation.dynamicErrors[0]).toBe(syncErr)
      expect(validation.dynamicErrors[1]).not.toBe(syncErr)
      expect(validation.dynamicErrors[1].message).toContain(
        'Route "/client-sync"'
      )
    })

    it('ignores entries whose componentStack is not a string', () => {
      const workStore = createMockWorkStore('/missing-stack')
      const serverDynamic = createDynamicTrackingState(false)
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createDynamicValidationState(false)

      const missing = createCountedErrorInfo(undefined)
      trackAllowedDynamicAccess(
        new Error('interrupted'),
        workStore,
        missing.errorInfo,
        validation,
        clientDynamic
      )

      expect(() =>
        throwIfDisallowedDynamic(
          workStore,
          PreludeState.Empty,
          validation,
          serverDynamic,
          false
        )
      ).toThrow(StaticGenBailoutError)

      expect(missing.getReadCount()).toBe(1)
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('unable to determine a reason')
      )
    })
  })

  describe('trackDynamicHoleInStaticShell + getStaticShellDisallowedDynamicReasons', () => {
    it('stops after the first Suspense hole on a full prelude', () => {
      const workStore = createMockWorkStore('/shell')
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createDynamicValidationState(false)

      const holes = Array.from({ length: 5 }, () =>
        createCountedErrorInfo(SUSPENSE_BODY_STACK)
      )
      for (const hole of holes) {
        trackDynamicHoleInStaticShell(
          new Error('interrupted'),
          workStore,
          hole.errorInfo,
          validation,
          clientDynamic,
          DynamicHoleKind.Dynamic
        )
      }

      const reasons = getStaticShellDisallowedDynamicReasons(
        workStore,
        PreludeState.Full,
        validation,
        false
      )

      expect(reasons).toEqual([])
      expect(holes.map((h) => h.getReadCount())).toEqual([1, 0, 0, 0, 0])
      expect(validation.pendingDynamicAccesses).toHaveLength(0)
    })

    it('returns dynamic metadata error with stack when metadata is the only dynamic hole', () => {
      const workStore = createMockWorkStore('/shell-meta')
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createDynamicValidationState(false)

      const meta = createCountedErrorInfo(METADATA_STACK)
      trackDynamicHoleInStaticShell(
        new Error('interrupted'),
        workStore,
        meta.errorInfo,
        validation,
        clientDynamic,
        DynamicHoleKind.Dynamic
      )

      const reasons = getStaticShellDisallowedDynamicReasons(
        workStore,
        PreludeState.Full,
        validation,
        false
      )

      expect(reasons).toHaveLength(1)
      expect(reasons[0].message).toContain('Route "/shell-meta"')
      expect(reasons[0].stack).toContain(METADATA_BOUNDARY_NAME)
    })

    it('stops early on outlet Suspense-above-body when prelude is empty', () => {
      const workStore = createMockWorkStore('/shell-outlet')
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createDynamicValidationState(false)

      const outlet = createCountedErrorInfo(
        OUTLET_WITH_SUSPENSE_ABOVE_BODY_STACK
      )
      const body = createCountedErrorInfo(UNGUARDED_BODY_STACK)

      trackDynamicHoleInStaticShell(
        new Error('interrupted'),
        workStore,
        outlet.errorInfo,
        validation,
        clientDynamic,
        DynamicHoleKind.Runtime
      )
      trackDynamicHoleInStaticShell(
        new Error('interrupted'),
        workStore,
        body.errorInfo,
        validation,
        clientDynamic,
        DynamicHoleKind.Runtime
      )

      const reasons = getStaticShellDisallowedDynamicReasons(
        workStore,
        PreludeState.Empty,
        validation,
        false
      )

      expect(reasons).toEqual([])
      expect(outlet.getReadCount()).toBe(1)
      expect(body.getReadCount()).toBe(0)
    })

    it('stops early on a disallowed body hole during full prelude without reading later metadata holes', () => {
      const workStore = createMockWorkStore('/shell-body-then-meta')
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createDynamicValidationState(false)

      const body = createCountedErrorInfo(UNGUARDED_BODY_STACK)
      const meta = createCountedErrorInfo(METADATA_STACK)

      trackDynamicHoleInStaticShell(
        new Error('interrupted'),
        workStore,
        body.errorInfo,
        validation,
        clientDynamic,
        DynamicHoleKind.Dynamic
      )
      trackDynamicHoleInStaticShell(
        new Error('interrupted'),
        workStore,
        meta.errorInfo,
        validation,
        clientDynamic,
        DynamicHoleKind.Dynamic
      )

      const reasons = getStaticShellDisallowedDynamicReasons(
        workStore,
        PreludeState.Full,
        validation,
        false
      )

      expect(reasons).toEqual([])
      expect(body.getReadCount()).toBe(1)
      expect(meta.getReadCount()).toBe(0)
    })
  })

  describe('trackDynamicAccessInStaticRoute + getDisallowedReasonsInStaticRoute', () => {
    it('skips componentStack reads for fallback shells and allowed empty non-partial shells', () => {
      const workStore = createMockWorkStore('/static-route')
      const clientDynamic = createDynamicTrackingState(false)

      const fallbackValidation = createDynamicValidationState(false)
      const fallbackHole = createCountedErrorInfo(UNGUARDED_BODY_STACK)
      trackDynamicAccessInStaticRoute(
        new Error('interrupted'),
        workStore,
        fallbackHole.errorInfo,
        fallbackValidation,
        clientDynamic,
        true,
        DynamicHoleKind.RuntimeOrDynamic
      )
      expect(
        getDisallowedReasonsInStaticRoute(
          workStore,
          PreludeState.Empty,
          fallbackValidation,
          null,
          true,
          false,
          true
        )
      ).toEqual([])
      expect(fallbackHole.getReadCount()).toBe(0)

      const emptyAllowedValidation = createDynamicValidationState(false)
      const emptyAllowedHole = createCountedErrorInfo(UNGUARDED_BODY_STACK)
      trackDynamicAccessInStaticRoute(
        new Error('interrupted'),
        workStore,
        emptyAllowedHole.errorInfo,
        emptyAllowedValidation,
        clientDynamic,
        false,
        DynamicHoleKind.RuntimeOrDynamic
      )
      expect(
        getDisallowedReasonsInStaticRoute(
          workStore,
          PreludeState.Empty,
          emptyAllowedValidation,
          null,
          false,
          true,
          false
        )
      ).toEqual([])
      expect(emptyAllowedHole.getReadCount()).toBe(0)
    })

    it('reports server-partial holes even inside Suspense with component stacks', () => {
      const workStore = createMockWorkStore('/static-partial')
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createDynamicValidationState(false)

      const hole = createCountedErrorInfo(SUSPENSE_BODY_STACK)
      trackDynamicAccessInStaticRoute(
        new Error('interrupted'),
        workStore,
        hole.errorInfo,
        validation,
        clientDynamic,
        true,
        DynamicHoleKind.RuntimeOrDynamic
      )

      const reasons = getDisallowedReasonsInStaticRoute(
        workStore,
        PreludeState.Full,
        validation,
        null,
        false,
        true,
        true
      )

      expect(hole.getReadCount()).toBe(1)
      expect(reasons).toHaveLength(1)
      expect(reasons[0].message).toContain('Route "/static-partial"')
      expect(reasons[0].stack).toContain('at DynamicChild (<anonymous>)')
    })

    it('stops early on Suspense-above-body for non-partial static routes and reports metadata/viewport errors with stacks', () => {
      const workStore = createMockWorkStore('/static-meta-vp')
      const clientDynamic = createDynamicTrackingState(false)

      const optInValidation = createDynamicValidationState(false)
      const suspenseAboveBody = createCountedErrorInfo(
        SUSPENSE_ABOVE_BODY_STACK
      )
      const laterHole = createCountedErrorInfo(UNGUARDED_BODY_STACK)
      trackDynamicAccessInStaticRoute(
        new Error('interrupted'),
        workStore,
        suspenseAboveBody.errorInfo,
        optInValidation,
        clientDynamic,
        false,
        DynamicHoleKind.RuntimeOrDynamic
      )
      trackDynamicAccessInStaticRoute(
        new Error('interrupted'),
        workStore,
        laterHole.errorInfo,
        optInValidation,
        clientDynamic,
        false,
        DynamicHoleKind.RuntimeOrDynamic
      )

      expect(
        getDisallowedReasonsInStaticRoute(
          workStore,
          PreludeState.Empty,
          optInValidation,
          null,
          false,
          false,
          false
        )
      ).toEqual([])
      expect(suspenseAboveBody.getReadCount()).toBe(1)
      expect(laterHole.getReadCount()).toBe(0)

      const metaVpValidation = createDynamicValidationState(false)
      const metaHole = createCountedErrorInfo(METADATA_STACK)
      const vpHole = createCountedErrorInfo(VIEWPORT_STACK)
      trackDynamicAccessInStaticRoute(
        new Error('interrupted'),
        workStore,
        metaHole.errorInfo,
        metaVpValidation,
        clientDynamic,
        true,
        DynamicHoleKind.RuntimeOrDynamic
      )
      trackDynamicAccessInStaticRoute(
        new Error('interrupted'),
        workStore,
        vpHole.errorInfo,
        metaVpValidation,
        clientDynamic,
        true,
        DynamicHoleKind.RuntimeOrDynamic
      )

      const reasons = getDisallowedReasonsInStaticRoute(
        workStore,
        PreludeState.Empty,
        metaVpValidation,
        null,
        false,
        false,
        true
      )
      expect(reasons).toHaveLength(2)
      expect(reasons[0].stack).toContain(METADATA_BOUNDARY_NAME)
      expect(reasons[1].stack).toContain(VIEWPORT_BOUNDARY_NAME)
    })
  })

  describe('instant navigation validation', () => {
    function createBoundaryState(
      allRendered: boolean
    ): ValidationBoundaryTracking {
      return {
        requiredIds: new Map([['id-1', ['app/page.tsx']]]),
        renderedIds: allRendered ? new Set(['id-1']) : new Set(),
      }
    }

    it('skips componentStack reads when missingSampleErrors take precedence', () => {
      const workStore = createMockWorkStore('/nav')
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createInstantValidationState([null])
      const boundaryState = createBoundaryState(true)

      const hole = createCountedErrorInfo(NAV_UNGUARDED_STACK)
      const thrown = createCountedErrorInfo(NAV_UNGUARDED_STACK)

      trackDynamicHoleInNavigation(
        new Error('interrupted'),
        workStore,
        hole.errorInfo,
        validation,
        clientDynamic,
        DynamicHoleKind.Dynamic,
        boundaryState
      )
      trackThrownErrorInNavigation(
        workStore,
        validation,
        new Error('boom'),
        thrown.errorInfo,
        false,
        'error'
      )

      const missingSampleError = new InstantValidationError('missing sample')
      const result = getNavigationDisallowedDynamicReasons(
        workStore,
        PreludeState.Full,
        validation,
        { missingSampleErrors: [missingSampleError] },
        boundaryState,
        false
      )

      expect(result).toEqual([missingSampleError])
      expect(hole.getReadCount()).toBe(0)
      expect(thrown.getReadCount()).toBe(0)
      expect(validation.pendingEvents).toHaveLength(0)
    })

    it('evaluates guarded and unguarded navigation holes lazily with exact stacks', () => {
      const workStore = createMockWorkStore('/nav-holes')
      const clientDynamic = createDynamicTrackingState(false)
      const rootConfigError = new Error('instant config')
      const validation = createInstantValidationState([() => rootConfigError])
      const boundaryState = createBoundaryState(true)

      const guarded = createCountedErrorInfo(NAV_GUARDED_STACK)
      const unguarded = createCountedErrorInfo(NAV_UNGUARDED_STACK)

      trackDynamicHoleInNavigation(
        new Error('interrupted'),
        workStore,
        guarded.errorInfo,
        validation,
        clientDynamic,
        DynamicHoleKind.Dynamic,
        boundaryState
      )
      trackDynamicHoleInNavigation(
        new Error('interrupted'),
        workStore,
        unguarded.errorInfo,
        validation,
        clientDynamic,
        DynamicHoleKind.Dynamic,
        boundaryState
      )

      expect(guarded.getReadCount()).toBe(0)
      expect(unguarded.getReadCount()).toBe(0)

      const result = getNavigationDisallowedDynamicReasons(
        workStore,
        PreludeState.Full,
        validation,
        null,
        boundaryState,
        false
      )

      expect(Array.isArray(result)).toBe(true)
      const errors = result as Error[]
      expect(errors).toHaveLength(1)
      expect(errors[0].stack).toContain('at DynamicChild (<anonymous>)')
      expect(errors[0].cause).toBe(rootConfigError)
      expect(guarded.getReadCount()).toBe(1)
      expect(unguarded.getReadCount()).toBe(1)
      expect(validation.pendingEvents).toHaveLength(0)
    })

    it('captures boundary rendered state synchronously for holes outside the validation boundary', () => {
      const workStore = createMockWorkStore('/nav-parent')
      const clientDynamic = createDynamicTrackingState(false)
      const validation = createInstantValidationState([null])
      const boundaryState = createBoundaryState(false)

      const outsideHole = createCountedErrorInfo(NAV_OUTSIDE_BOUNDARY_STACK)
      trackDynamicHoleInNavigation(
        new Error('interrupted'),
        workStore,
        outsideHole.errorInfo,
        validation,
        clientDynamic,
        DynamicHoleKind.Dynamic,
        boundaryState
      )

      // Even if a boundary renders later, the hole's state was captured when tracked.
      boundaryState.renderedIds.add('id-1')

      const result = getNavigationDisallowedDynamicReasons(
        workStore,
        PreludeState.Empty,
        validation,
        null,
        boundaryState,
        false
      )

      expect(Array.isArray(result)).toBe(true)
      expect((result as Error[])[0].message).toContain(
        'Client Component in a parent segment prevented the page from rendering'
      )
      expect(outsideHole.getReadCount()).toBe(1)
    })
  })
})
