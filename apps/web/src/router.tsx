import { createRootRoute, createRoute, createRouter, Outlet } from '@tanstack/react-router'
import { Toaster } from '@/components/ui/sonner'
import { Landing } from './pages/landing'
import { NewRoom } from './pages/new'
import { Join } from './pages/join'
import { Room } from './pages/room'

function Root() {
  return (
    <>
      <Outlet />
      <Toaster position="top-center" />
    </>
  )
}

const rootRoute = createRootRoute({ component: Root })

const landingRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: Landing })
const newRoute = createRoute({ getParentRoute: () => rootRoute, path: '/new', component: NewRoom })
const joinRoute = createRoute({ getParentRoute: () => rootRoute, path: '/join/$code', component: Join })
const roomRoute = createRoute({ getParentRoute: () => rootRoute, path: '/room/$code', component: Room })

const routeTree = rootRoute.addChildren([landingRoute, newRoute, joinRoute, roomRoute])

export const router = createRouter({ routeTree, defaultPreload: false })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
