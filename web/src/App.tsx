import ApplyWindow from './apply/ApplyWindow'
import ModerationWindow from './apply/ModerationWindow'
import AssistantWindow from './assistant/AssistantWindow'
import MapView from './map/MapView'
import CityPanel from './panel/CityPanel'
import Sidebar from './panel/Sidebar'
import TimeMachine from './panel/TimeMachine'
import TourPanel from './tour/TourPanel'
import { useTourStore } from './tour/tourStore'

export default function App() {
  const tour = useTourStore((s) => s.active)
  return (
    <div className="relative h-full w-full overflow-hidden">
      <MapView />
      {/* Darkened edges draw the eye to the middle of the map. */}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_55%,var(--vignette)_100%)]" />
      {/* Panels float over the map; only the panels themselves take clicks.
          On a wide screen they are windows that can be moved and resized. */}
      <div className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-between gap-2 p-2 sm:block sm:p-0">
        {/* First, so a window dragged over the bar covers it and not the other way round. */}
        <TimeMachine />
        <Sidebar />
        <AssistantWindow />
        <ApplyWindow />
        {/* Renders only when the address has the "moderate" parameter. */}
        <ModerationWindow />
        {/* The route and the city share the right-hand window. */}
        {tour ? <TourPanel /> : <CityPanel />}
      </div>
    </div>
  )
}
