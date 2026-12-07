import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import * as maplibregl from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'

import { supabase } from './lib/supabase'
import { isBeachMapAdmin, loadActiveSectorGeometries, saveBeachSector, deactivateBeachSector, signInBeachMapAdmin, signOutBeachMapAdmin, type SavedSector } from './lib/beachSectorGeometry'
import type { Feature, Polygon, Position } from 'geojson'

import 'maplibre-gl/dist/maplibre-gl.css'
import './App.css'

maplibregl.setWorkerUrl(workerUrl)

type SectorWeather = { temperature: number; weatherCode: number }

type Sector = {
  sector_id: number
  name: string
  access_name: string | null

  latitude: number
  longitude: number

  report_id: number | null

  algae: string | null
  waves: string | null
  jellyfish: string | null

  status_color:
    | 'green'
    | 'yellow'
    | 'red'
    | 'gray'

  main_icon: string | null

  last_updated: string | null
  confirmation_count: number
  exact_confirmation_count: number
  last_exact_confirmation_at: string | null
  latest_observation_algae: string | null
  latest_observation_waves: string | null
  latest_observation_jellyfish: string | null
  latest_observation_at: string | null
  latest_observation_differs: boolean
  algae_none_count: number
  algae_low_count: number
  algae_high_count: number
  waves_none_count: number
  waves_medium_count: number
  waves_high_count: number
  jellyfish_none_count: number
  jellyfish_low_count: number
  jellyfish_high_count: number
  beach_type: 'sand' | 'pebble'
}


type SectorStatusRow = Record<string, unknown>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeSectorStatus(value: unknown): Sector {
  const row: SectorStatusRow = isRecord(value) ? value : {}
  const number = (key: string) => Number(row[key] ?? 0)
  const nullableText = (key: string) => typeof row[key] === 'string' ? row[key] as string : null
  const status = row.status_color
  return {
    sector_id: number('sector_id'),
    name: typeof row['Имя'] === 'string' ? row['Имя'] : typeof row.name === 'string' ? row.name : 'Без названия',
    access_name: nullableText('access_name'),
    latitude: number('latitude'),
    longitude: number('longitude'),
    report_id: row.report_id == null ? null : Number(row.report_id),
    algae: nullableText('algae'),
    waves: nullableText('waves'),
    jellyfish: nullableText('jellyfish'),
    status_color: status === 'green' || status === 'yellow' || status === 'red' || status === 'gray' ? status : 'gray',
    main_icon: nullableText('main_icon'),
    last_updated: nullableText('last_updated'),
    confirmation_count: number('confirmation_count'),
    exact_confirmation_count: number('exact_confirmation_count'),
    last_exact_confirmation_at: nullableText('last_exact_confirmation_at'),
    latest_observation_algae: nullableText('latest_observation_algae'),
    latest_observation_waves: nullableText('latest_observation_waves'),
    latest_observation_jellyfish: nullableText('latest_observation_jellyfish'),
    latest_observation_at: nullableText('latest_observation_at'),
    latest_observation_differs: row.latest_observation_differs === true,
    algae_none_count: number('algae_none_count'),
    algae_low_count: number('algae_low_count'),
    algae_high_count: number('algae_high_count'),
    waves_none_count: number('waves_none_count'),
    waves_medium_count: number('waves_medium_count'),
    waves_high_count: number('waves_high_count'),
    jellyfish_none_count: number('jellyfish_none_count'),
    jellyfish_low_count: number('jellyfish_low_count'),
    jellyfish_high_count: number('jellyfish_high_count'),
    beach_type: row.beach_type === 'pebble' ? 'pebble' : 'sand',
  }
}

function parsePolygon(value: unknown): Polygon | null {
  let parsed = value
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed) as unknown } catch { return null }
  }
  if (!isRecord(parsed)) return null
  if (parsed.type === 'Feature') parsed = parsed.geometry
  if (!isRecord(parsed) || parsed.type !== 'Polygon' || !Array.isArray(parsed.coordinates)) return null
  return parsed as unknown as Polygon
}

function parsePolygonOrMultiPolygon(value: unknown): Polygon | import('geojson').MultiPolygon | null {
  let parsed = value
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed) as unknown } catch { return null }
  }
  if (!isRecord(parsed)) return null
  if (parsed.type === 'Feature') parsed = parsed.geometry
  if (!isRecord(parsed) || !Array.isArray(parsed.coordinates)) return null
  if (parsed.type === 'Polygon' || parsed.type === 'MultiPolygon') return parsed as unknown as Polygon | import('geojson').MultiPolygon
  return null
}

function getBeachPhotoPath(sector: Sector) {
  const surface = sector.beach_type === 'pebble' ? 'pebble' : 'sand'

  // Серый статус означает, что отчёт отсутствует или устарел.
  // В этом случае показываем только море, без пляжа.
  if (sector.status_color === 'gray' || !sector.report_id) {
    return '/images/beach/sea-no-data.webp'
  }

  // Приоритет совпадает с логикой статуса сектора:
  // водоросли → волны → медузы.
  let condition = 'clear'
  if (sector.algae === 'high') condition = 'algae-high'
  else if (sector.algae === 'low') condition = 'algae-low'
  else if (sector.waves === 'high') condition = 'waves-high'
  else if (sector.waves === 'medium') condition = 'waves-medium'
  else if (sector.jellyfish === 'high') condition = 'jellyfish-high'
  else if (sector.jellyfish === 'low') condition = 'jellyfish-low'

  return `/images/beach/${surface}-${condition}.webp`
}

function getMainStatusText(sector: Sector) {
  if (sector.status_color === 'gray') return 'Данные устарели'
  if (sector.algae === 'high') return 'Много водорослей'
  if (sector.algae === 'low') return 'Немного водорослей'
  if (sector.waves === 'high') return 'Сильные волны'
  if (sector.waves === 'medium') return 'Небольшие волны'
  if (sector.jellyfish === 'high') return 'Много медуз'
  if (sector.jellyfish === 'low') return 'Немного медуз'
  return 'Отличные условия'
}

function getConditionLabel(kind: 'algae' | 'waves' | 'jellyfish', value: string | null) {
  if (kind === 'waves') {
    if (value === 'none') return 'Нет'
    if (value === 'medium') return 'Небольшие'
    if (value === 'high') return 'Сильные'
    return 'Нет данных'
  }
  if (value === 'none') return 'Нет'
  if (value === 'low') return 'Немного'
  if (value === 'high') return 'Много'
  return 'Нет данных'
}

function formatPeopleCount(count: number) {
  const mod100 = count % 100
  const mod10 = count % 10
  const noun = mod100 >= 11 && mod100 <= 14 ? 'человек'
    : mod10 === 1 ? 'человек'
    : mod10 >= 2 && mod10 <= 4 ? 'человека'
    : 'человек'
  const singular = mod10 === 1 && mod100 !== 11
  return `${count} ${noun} ${singular ? 'подтвердил' : 'подтвердили'} это состояние`
}

function formatTime(value: string | null) {
  return value
    ? new Date(value).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
    : null
}

function getWeatherDescription(code: number) {
  if (code === 0) return 'Солнечно'
  if (code === 1) return 'Преимущественно ясно'
  if (code === 2) return 'Переменная облачность'
  if (code === 3) return 'Облачно'
  if (code === 45 || code === 48) return 'Туман'
  if (code >= 51 && code <= 57) return 'Морось'
  if (code >= 61 && code <= 67) return 'Дождь'
  if (code >= 71 && code <= 77) return 'Снег'
  if (code >= 80 && code <= 82) return 'Ливень'
  if (code >= 85 && code <= 86) return 'Снегопад'
  if (code >= 95) return 'Гроза'
  return 'Погодные условия'
}

function WeatherIcon({ code }: { code: number }) {
  const kind = code === 0 ? 'sun' : code <= 3 ? 'cloud' : code >= 51 ? 'rain' : 'cloud'
  const common = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  return (
    <svg viewBox="0 0 48 48" width="34" height="34" aria-hidden="true" {...common}>
      {kind === 'sun' && <><circle cx="24" cy="24" r="8" /><path d="M24 4v6M24 38v6M4 24h6M38 24h6M9.9 9.9l4.2 4.2M33.9 33.9l4.2 4.2M38.1 9.9l-4.2 4.2M14.1 33.9l-4.2 4.2" /></>}
      {kind === 'cloud' && <><path d="M13 32h22a7 7 0 0 0 .5-14A12 12 0 0 0 12 20a6 6 0 0 0 1 12Z" /><path d="M17 12a12 12 0 0 1 16 2" opacity=".55" /></>}
      {kind === 'rain' && <><path d="M12 27h23a7 7 0 0 0 .5-14A12 12 0 0 0 12 15a6 6 0 0 0 0 12Z" /><path d="m17 33-2 5m11-5-2 5m11-5-2 5" /></>}
    </svg>
  )
}

function App() {
  const mapContainer =
    useRef<HTMLDivElement>(null)

  const mapRef =
    useRef<maplibregl.Map | null>(null)
  const initialMapViewSetRef = useRef(false)
  const userLocationMarkerRef = useRef<maplibregl.Marker | null>(null)
  const userLocationButtonRef = useRef<HTMLButtonElement | null>(null)

  const displayUserLocation = (
    map: maplibregl.Map,
    longitude: number,
    latitude: number,
    moveMap: boolean,
  ) => {
    const markerElement = document.createElement('div')
    markerElement.className = 'user-location-marker'
    markerElement.setAttribute('aria-label', 'Ваше местоположение')
    markerElement.innerHTML = '<span></span>'
    if (userLocationMarkerRef.current) userLocationMarkerRef.current.remove()
    userLocationMarkerRef.current = new maplibregl.Marker({
      element: markerElement,
      anchor: 'center',
    }).setLngLat([longitude, latitude]).addTo(map)

    if (moveMap) {
      map.flyTo({
        center: [longitude, latitude],
        zoom: Math.max(map.getZoom(), 14),
        duration: 900,
      })
    }
    if (userLocationButtonRef.current) {
      userLocationButtonRef.current.title = 'Ваше местоположение'
      userLocationButtonRef.current.setAttribute('aria-label', 'Ваше местоположение')
      userLocationButtonRef.current.classList.remove('is-locating')
    }
  }

  const requestUserLocation = (map: maplibregl.Map) => {
    if (!navigator.geolocation) {
      if (userLocationButtonRef.current) userLocationButtonRef.current.title = 'Геолокация не поддерживается браузером'
      return
    }
    if (userLocationButtonRef.current) {
      userLocationButtonRef.current.classList.add('is-locating')
      userLocationButtonRef.current.title = 'Определяем местоположение…'
    }
    navigator.geolocation.getCurrentPosition(
      (position) => displayUserLocation(
        map,
        position.coords.longitude,
        position.coords.latitude,
        true,
      ),
      (error) => {
        if (userLocationButtonRef.current) {
          userLocationButtonRef.current.classList.remove('is-locating')
          userLocationButtonRef.current.title = error.code === error.PERMISSION_DENIED
            ? 'Разрешите доступ к местоположению в настройках браузера'
            : 'Не удалось определить местоположение. Попробуйте ещё раз'
        }
      },
      { enableHighAccuracy: false, timeout: 12000, maximumAge: 60000 },
    )
  }

  const sectorsRef =
    useRef<Sector[]>([])

  const [sectors, setSectors] =
    useState<Sector[]>([])
  const [surfaceFilter, setSurfaceFilter] = useState<'all' | 'sand' | 'pebble'>('all')
  const [statusFilters, setStatusFilters] = useState<Array<'green' | 'yellow' | 'red' | 'gray'>>(['green','yellow','red','gray'])
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [searchBusy, setSearchBusy] = useState(false)
  const [searchMessage, setSearchMessage] = useState('')
  const filtersOpenRef = useRef(false)
  const filterDragRef = useRef<{ pointerId: number; startY: number; deltaY: number } | null>(null)
  useEffect(() => { filtersOpenRef.current = filtersOpen }, [filtersOpen])
  const handleFilterDragStart = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!filtersOpen || event.button !== 0) return
    const panel = event.currentTarget.closest('.footer') as HTMLElement | null
    if (panel) { panel.style.animation = 'none'; panel.style.transition = 'none' }
    filterDragRef.current = { pointerId: event.pointerId, startY: event.clientY, deltaY: 0 }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const handleFilterDragMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = filterDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    drag.deltaY = Math.max(0, event.clientY - drag.startY)
    const panel = event.currentTarget.closest('.footer') as HTMLElement | null
    if (panel) panel.style.transform = 'translate3d(-50%, ' + drag.deltaY + 'px, 0)'
  }
  const handleFilterDragEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = filterDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    filterDragRef.current = null
    const panel = event.currentTarget.closest('.footer') as HTMLElement | null
    if (!panel) return
    panel.style.transition = 'transform .23s cubic-bezier(.2,.75,.25,1), opacity .23s ease'
    const threshold = Math.max(90, panel.getBoundingClientRect().height * 0.28)
    if (drag.deltaY >= threshold) {
      panel.style.transform = 'translate3d(-50%, ' + (panel.getBoundingClientRect().height + 40) + 'px, 0)'
      panel.style.opacity = '0'
      window.setTimeout(() => { setFiltersOpen(false); panel.style.transform = ''; panel.style.opacity = '' }, 230)
    } else {
      panel.style.transform = 'translate3d(-50%, 0, 0)'
      window.setTimeout(() => { panel.style.transform = '' }, 230)
    }
  }
  const [selectedSector, setSelectedSector] =
    useState<Sector | null>(null)
  const selectedSectorRef = useRef<Sector | null>(null)
  const previousSelectedSectorRef = useRef<Sector | null>(null)
  const [coordinatesCopied, setCoordinatesCopied] = useState(false)
  const [routeOptionsOpen, setRouteOptionsOpen] = useState(false)

  const copySectorCoordinates = async (latitude: number, longitude: number) => {
    const coordinates = `${latitude}, ${longitude}`
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(coordinates)
      } else {
        const field = document.createElement('textarea')
        field.value = coordinates
        field.style.position = 'fixed'
        field.style.opacity = '0'
        document.body.appendChild(field)
        field.select()
        const copied = document.execCommand('copy')
        field.remove()
        if (!copied) throw new Error('Clipboard copy failed')
      }
      setCoordinatesCopied(true)
      window.setTimeout(() => setCoordinatesCopied(false), 2200)
    } catch {
      setCoordinatesCopied(false)
    }
  }
  const panelTouchRef = useRef<{ startY: number; startX: number; dragging: boolean; deltaY: number } | null>(null)

  // Native non-passive touch listeners let the content scroll normally first,
  // then hand a downward gesture to the outer sheet at scrollTop === 0.
  useEffect(() => {
    if (!selectedSector) return
    const scroll = document.querySelector('.sector-panel-scroll') as HTMLElement | null
    if (!scroll) return

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        panelTouchRef.current = null
        return
      }
      const target = event.target as HTMLElement | null
      if (target?.closest('button, a, input, textarea, select, [data-no-panel-drag]')) {
        panelTouchRef.current = null
        return
      }
      const touch = event.touches[0]
      panelTouchRef.current = { startY: touch.clientY, startX: touch.clientX, dragging: false, deltaY: 0 }
    }

    const onTouchMove = (event: TouchEvent) => {
      const gesture = panelTouchRef.current
      if (!gesture || event.touches.length !== 1) return
      const touch = event.touches[0]
      const deltaX = touch.clientX - gesture.startX
      const deltaY = touch.clientY - gesture.startY

      // Preserve horizontal photo galleries and other horizontal gestures.
      if (!gesture.dragging && Math.abs(deltaX) > Math.abs(deltaY) * 1.15) {
        panelTouchRef.current = null
        return
      }

      if (!gesture.dragging) {
        if (deltaY <= 0) return
        if (scroll.scrollTop > 0) return
        gesture.dragging = true
        gesture.startY = touch.clientY
      }

      if (gesture.dragging) {
        event.preventDefault()
        gesture.deltaY = Math.max(0, touch.clientY - gesture.startY)
        const panel = scroll.closest('.sector-panel') as HTMLElement | null
        if (panel) panel.style.setProperty('--panel-drag-y', gesture.deltaY + 'px')
      }
    }

    const finishTouchDrag = () => {
      const gesture = panelTouchRef.current
      panelTouchRef.current = null
      if (!gesture?.dragging) return
      const panel = scroll.closest('.sector-panel') as HTMLElement | null
      if (!panel) return
      const threshold = Math.max(90, panel.getBoundingClientRect().height * 0.28)
      panel.style.transition = 'transform .23s cubic-bezier(.2,.75,.25,1), opacity .23s ease'
      if (gesture.deltaY >= threshold) {
        panel.style.setProperty('--panel-drag-y', (panel.getBoundingClientRect().height + 40) + 'px')
        panel.style.opacity = '0'
        window.setTimeout(() => {
          handleSelectSector(null)
          panel.style.removeProperty('--panel-drag-y')
          panel.style.opacity = ''
          panel.style.transition = ''
        }, 230)
      } else {
        panel.style.setProperty('--panel-drag-y', '0px')
        window.setTimeout(() => {
          panel.style.removeProperty('--panel-drag-y')
          panel.style.transition = ''
        }, 230)
      }
    }

    const onTouchEnd = () => finishTouchDrag()
    const onTouchCancel = () => {
      const gesture = panelTouchRef.current
      panelTouchRef.current = null
      if (!gesture?.dragging) return
      const panel = scroll.closest('.sector-panel') as HTMLElement | null
      if (!panel) return
      panel.style.transition = 'transform .18s ease'
      panel.style.setProperty('--panel-drag-y', '0px')
      window.setTimeout(() => {
        panel.style.removeProperty('--panel-drag-y')
        panel.style.transition = ''
      }, 180)
    }

    scroll.addEventListener('touchstart', onTouchStart, { passive: true })
    scroll.addEventListener('touchmove', onTouchMove, { passive: false })
    scroll.addEventListener('touchend', onTouchEnd, { passive: true })
    scroll.addEventListener('touchcancel', onTouchCancel, { passive: true })
    return () => {
      scroll.removeEventListener('touchstart', onTouchStart)
      scroll.removeEventListener('touchmove', onTouchMove)
      scroll.removeEventListener('touchend', onTouchEnd)
      scroll.removeEventListener('touchcancel', onTouchCancel)
      panelTouchRef.current = null
    }
  }, [selectedSector?.sector_id])

  const [sectorWeather, setSectorWeather] = useState<SectorWeather | null>(null)
  const [weatherLoading, setWeatherLoading] = useState(false)
  const weatherCache = useRef(new Map<number, { value: SectorWeather; savedAt: number }>())

  useEffect(() => {
    if (!selectedSector) return

    const cached = weatherCache.current.get(selectedSector.sector_id)
    if (cached && Date.now() - cached.savedAt < 30 * 60 * 1000) return

    const controller = new AbortController()

    supabase.functions.invoke('sector-weather', {
      body: {
        sector_id: selectedSector.sector_id,
      },
      signal: controller.signal,
    })
      .then(({ data, error }) => {
        if (error) throw error
        const temperature = Number(data?.temperature)
        const weatherCode = Number(data?.weatherCode)
        if (!Number.isFinite(temperature) || !Number.isFinite(weatherCode)) {
          throw new Error('Weather data is incomplete')
        }
        const value = {
          temperature: Math.round(temperature),
          weatherCode: Math.round(weatherCode),
        }
        weatherCache.current.set(selectedSector.sector_id, { value, savedAt: Date.now() })
        setSectorWeather(value)
      })
      .catch(error => {
        if (error.name !== 'AbortError') {
          console.error('Не удалось загрузить погоду:', error)
          setSectorWeather(null)
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setWeatherLoading(false)
      })

    return () => controller.abort()
  }, [selectedSector?.sector_id, selectedSector?.latitude, selectedSector?.longitude])

  const hasActiveFilters = surfaceFilter !== 'all' || statusFilters.length !== 4
  const resetFilters = () => {
    setSurfaceFilter('all')
    setStatusFilters(['green', 'yellow', 'red', 'gray'])
  }
  const visibleSectors = sectors.filter(sector => (surfaceFilter === 'all' || sector.beach_type === surfaceFilter) && statusFilters.includes(sector.status_color))

  const findNearestBeach = (useConditions: boolean) => {
    const map = mapRef.current
    if (!map) return
    if (!navigator.geolocation) {
      setSearchMessage('Ваш браузер не поддерживает определение местоположения.')
      return
    }

    const candidates = (useConditions ? visibleSectors : sectors).filter(sector =>
      Number.isFinite(sector.latitude) &&
      Number.isFinite(sector.longitude) &&
      (sector.latitude !== 0 || sector.longitude !== 0)
    )
    if (!candidates.length) {
      setSearchMessage(useConditions
        ? 'Нет пляжей с выбранными условиями. Попробуйте изменить параметры поиска.'
        : 'Пока нет секторов с координатами для поиска.')
      return
    }

    setSearchBusy(true)
    setSearchMessage('Определяем ваше местоположение…')
    navigator.geolocation.getCurrentPosition(
      position => {
        const toRadians = (degrees: number) => degrees * Math.PI / 180
        const distanceKm = (sector: Sector) => {
          const lat1 = toRadians(position.coords.latitude)
          const lat2 = toRadians(sector.latitude)
          const deltaLat = toRadians(sector.latitude - position.coords.latitude)
          const deltaLon = toRadians(sector.longitude - position.coords.longitude)
          const a = Math.sin(deltaLat / 2) ** 2 +
            Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2
          return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
        }
        const nearest = candidates
          .map(sector => ({ sector, distance: distanceKm(sector) }))
          .sort((a, b) => a.distance - b.distance)[0]
        if (!nearest) {
          setSearchMessage('Не удалось найти подходящий пляж.')
          setSearchBusy(false)
          return
        }
        displayUserLocation(map, position.coords.longitude, position.coords.latitude, false)
        setSearchMessage('')
        setSearchBusy(false)
        handleSelectSector(nearest.sector)
      },
      error => {
        setSearchBusy(false)
        setSearchMessage(error.code === error.PERMISSION_DENIED
          ? 'Разрешите доступ к геолокации, чтобы найти ближайший пляж.'
          : 'Не удалось определить местоположение. Попробуйте ещё раз.')
      },
      { enableHighAccuracy: false, timeout: 12000, maximumAge: 60000 },
    )
  }


  const isAdminRoute = window.location.pathname.replace(/\/+$/, '') === '/admin'
  const [editorOpen, setEditorOpen] = useState(isAdminRoute)
  const [drawingMode, setDrawingMode] = useState(false)
  const [editorMode, setEditorMode] = useState<'idle' | 'new' | 'selected' | 'editing'>('idle')
  const [selectedSavedSector, setSelectedSavedSector] = useState<SavedSector | null>(null)
  const [draftVertices, setDraftVertices] = useState<[number, number][]>([])
  const drawingModeRef = useRef(false)
  const draftVerticesRef = useRef<[number, number][]>([])
  const draggingVertexRef = useRef<number | null>(null)
  const [admin, setAdmin] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [authBusy, setAuthBusy] = useState(false)
  const [adminMessage, setAdminMessage] = useState('')
  const [sectorName, setSectorName] = useState('')
  const [accessName, setAccessName] = useState('')
  const [beachType, setBeachType] = useState<'sand' | 'pebble'>('sand')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [savedGeometry, setSavedGeometry] = useState<SavedSector[]>([])

  // При изменении фильтра автоматически показываем все найденные сектора.
  // Если результатов нет, сохраняем текущий ракурс — искать нечего.
  const previousFilterKeyRef = useRef('')
  useEffect(() => {
    const filterKey = `${surfaceFilter}|${[...statusFilters].sort().join(',')}`
    if (!previousFilterKeyRef.current) {
      previousFilterKeyRef.current = filterKey
      return
    }
    if (previousFilterKeyRef.current === filterKey) return
    previousFilterKeyRef.current = filterKey
    if (visibleSectors.length === 0) return

    const matchingIds = new Set(visibleSectors.map(sector => sector.sector_id))
    const bounds = new maplibregl.LngLatBounds()
    const extendCoordinates = (value: unknown): void => {
      if (Array.isArray(value) && typeof value[0] === 'number' && typeof value[1] === 'number') {
        bounds.extend([value[0], value[1]])
      } else if (Array.isArray(value)) {
        value.forEach(extendCoordinates)
      }
    }
    savedGeometry.forEach(item => {
      if (!matchingIds.has(Number(item.id))) return
      const geometry = parsePolygonOrMultiPolygon(item.geometry)
      if (geometry) extendCoordinates(geometry.coordinates)
    })
    const map = mapRef.current
    if (map && !bounds.isEmpty()) {
      map.fitBounds(bounds, {
        padding: { top: 80, bottom: 105, left: 55, right: 55 },
        maxZoom: 11.5,
        duration: 700,
      })
    }
  }, [surfaceFilter, statusFilters, sectors, savedGeometry, visibleSectors])
  const [saving, setSaving] = useState(false)
  const [reportAlgae, setReportAlgae] = useState('none')
  const [reportWaves, setReportWaves] = useState('none')
  const [reportJellyfish, setReportJellyfish] = useState('none')
  const [reportBusy, setReportBusy] = useState(false)
  const [reviewReportOpen, setReviewReportOpen] = useState(false)
  const [reportMessage, setReportMessage] = useState('')
  const [reportMode, setReportMode] = useState<'view' | 'edit'>('view')
  const [myReport, setMyReport] = useState<{ id: number; algae: string; waves: string; jellyfish: string; created_at: string } | null>(null)
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null)
  const [cooldownText, setCooldownText] = useState('')
  useEffect(() => {
    const map = mapRef.current
    if (!map) return

    const previousSector = previousSelectedSectorRef.current
    if (selectedSector) {
      // Карточка открыта: блокируем перемещение карты, оставляя возможность
      // коснуться её и закрыть карточку через общий обработчик click.
      map.dragPan.disable()
      map.dragRotate.disable()
      map.touchZoomRotate.disable()
      map.scrollZoom.disable()
      map.doubleClickZoom.disable()
      map.boxZoom.disable()
      map.keyboard.disable()

      const savedSector = savedGeometry.find(item => Number(item.id) === selectedSector.sector_id)
      const geometry = savedSector ? parsePolygonOrMultiPolygon(savedSector.geometry) : null
      const bounds = new maplibregl.LngLatBounds()
      const addCoordinates = (value: unknown): void => {
        if (Array.isArray(value) && typeof value[0] === 'number' && typeof value[1] === 'number') {
          bounds.extend([value[0], value[1]])
        } else if (Array.isArray(value)) {
          value.forEach(addCoordinates)
        }
      }
      if (geometry) addCoordinates(geometry.coordinates)

      if (!bounds.isEmpty()) {
        const panelHeight = document.querySelector('.sector-panel')?.getBoundingClientRect().height ?? 0
        map.fitBounds(bounds, {
          // Большие боковые отступы показывают соседние сектора,
          // нижний учитывает карточку и оставляет сектор над фотографией.
          padding: { top: 54, bottom: Math.round(panelHeight + 48), left: 88, right: 88 },
          maxZoom: 12.1,
          duration: 850,
        })
      } else if (selectedSector.latitude && selectedSector.longitude) {
        map.flyTo({ center: [selectedSector.longitude, selectedSector.latitude], zoom: 12.1, duration: 850 })
      }
    } else {
      // Карточка закрыта: возвращаем управление картой и приближаем
      // последний выбранный сектор до комфортного, но не максимального масштаба.
      map.dragPan.enable()
      map.dragRotate.enable()
      map.touchZoomRotate.enable()
      map.scrollZoom.enable()
      map.doubleClickZoom.enable()
      map.boxZoom.enable()
      map.keyboard.enable()

      if (previousSector?.latitude && previousSector.longitude) {
        map.flyTo({
          center: [previousSector.longitude, previousSector.latitude],
          zoom: 12.5,
          duration: 750,
        })
      }
    }

    previousSelectedSectorRef.current = selectedSector
  }, [selectedSector?.sector_id, savedGeometry])

  const hasDraftChanges = !!selectedSector && (
    reportAlgae !== (selectedSector.algae ?? 'none') ||
    reportWaves !== (selectedSector.waves ?? 'none') ||
    reportJellyfish !== (selectedSector.jellyfish ?? 'none')
  )


  /*
   * =====================================================
   * 1. ЗАГРУЗКА СЕКТОРОВ ИЗ SUPABASE
   * =====================================================
   */

  useEffect(() => {
    async function loadSectors() {
      console.log(
        'Загружаем сектора из Supabase...'
      )

      const { data, error } = await supabase
        .from('sector_card_details')
        .select('*')
        .order('sector_id')

      if (error) {
        console.error(
          'Ошибка загрузки секторов:',
          error
        )

        return
      }

      console.log(
        'Сектора из Supabase:',
        data
      )

      const normalizedSectors: Sector[] = (data ?? []).map(normalizeSectorStatus)

      console.log(
        'Нормализованные сектора:',
        normalizedSectors
      )

      sectorsRef.current =
        normalizedSectors

      setSectors(
        normalizedSectors
      )
    }

    loadSectors()
  }, [])

  useEffect(() => {
    let alive = true
    async function loadGeometryAndAdmin() {
      try {
        const [geometry, isAdmin] = await Promise.all([loadActiveSectorGeometries(), isBeachMapAdmin().catch(() => false)])
        if (!alive) return
        setSavedGeometry(geometry)
        setAdmin(isAdmin)
      } catch (e) {
        console.error('Не удалось загрузить геометрию секторов:', e)
        if (alive) setAdminMessage('Не удалось загрузить полигоны. Проверьте права SELECT на beach_sectors.')
      }
    }
    void loadGeometryAndAdmin()
    const { data: listener } = supabase.auth.onAuthStateChange(() => {
      void isBeachMapAdmin().then(setAdmin).catch(() => setAdmin(false))
    })
    return () => { alive = false; listener.subscription.unsubscribe() }
  }, [])

  /*
   * =====================================================
   * 2. СОЗДАНИЕ КАРТЫ
   * =====================================================
   */

  useEffect(() => {
    if (!mapContainer.current) {
      console.error(
        'Контейнер карты не найден'
      )

      return
    }

    const map =
      new maplibregl.Map({
        container:
          mapContainer.current,

        style: 'https://tiles.openfreemap.org/styles/positron',

        // Стартовый центр — ориентировочная середина пляжей Анапы и Витязево.
        // Точный охват будет рассчитан по геометрии всех секторов после загрузки.
        center: [37.285, 44.945],
        zoom: 10,
      })

    map.addControl(
      new maplibregl.NavigationControl(),
      'top-right'
    )

    let userLocationControlContainer: HTMLElement | null = null
    const userLocationControl = {
      onAdd: (controlMap: maplibregl.Map) => {
        const container = document.createElement('div')
        userLocationControlContainer = container
        container.className = 'maplibregl-ctrl maplibregl-ctrl-user-location'
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'user-location-control-button'
        button.title = 'Моё местоположение'
        button.setAttribute('aria-label', 'Определить моё местоположение')
        button.innerHTML = '<span class="user-location-control-icon" aria-hidden="true"></span>'
        button.addEventListener('click', () => requestUserLocation(controlMap))
        userLocationButtonRef.current = button
        container.appendChild(button)
        return container
      },
      onRemove: () => {
        userLocationControlContainer?.remove()
        userLocationControlContainer = null
        userLocationButtonRef.current = null
      },
    }
    map.addControl(userLocationControl, 'top-right')

    map.on('load', () => {
      console.log(
        'Карта MapLibre загружена'
      )

      map.addSource('saved-polygons', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
      map.addSource('sector-overview', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
       map.addLayer({
        id: 'saved-polygons-fill',
        type: 'fill',
        source: 'saved-polygons',
        minzoom: 11.5,
        paint: {
          'fill-color': [
            'match', ['get', 'status_color'],
            'green', '#4F9B7A',
            'yellow', '#E9A85B',
            'red', '#E76F70',
            '#A8B0BB',
          ],
          'fill-opacity': 0.46,
        },
      })

      map.addLayer({
        id: 'saved-polygons-line',
        type: 'line',
        source: 'saved-polygons',
        minzoom: 11.5,
        paint: {
          'line-color': [
            'match', ['get', 'status_color'],
            'green', '#286B4D',
            'yellow', '#95601C',
            'red', '#B94B50',
            '#737D8A',
          ],
          'line-width': 2,
        },
      })

      // На общем плане вместо мелких полигонов показываем цветные точки с белой обводкой.
      map.addLayer({
        id: 'sector-overview-points',
        type: 'circle',
        source: 'sector-overview',
        maxzoom: 11.5,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 8, 9.5, 12],
          'circle-color': [
            'match', ['get', 'status_color'],
            'green', '#4F9B7A',
            'yellow', '#E9A85B',
            'red', '#E76F70',
            '#A8B0BB',
          ],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2.5,
        },
      })

      // Клик по полигону открывает карточку состояния сектора.
      const openSectorFromFeature = (feature: maplibregl.MapGeoJSONFeature | undefined) => {
        if (drawingModeRef.current || selectedSectorRef.current || !feature) return
        const id = Number(feature?.properties?.sector_id)
        if (!Number.isFinite(id)) return
        const sector = sectorsRef.current.find((item) => item.sector_id === id)
        if (sector) {
          handleSelectSector(sector)
        } else {
          // Даже если строка отсутствует во view статусов, показываем сектор с серым статусом.
          handleSelectSector({
            sector_id: id,
            name: String(feature?.properties?.name ?? 'Пляжный сектор'),
            access_name: null,
            latitude: Number(feature?.properties?.latitude ?? 0),
            longitude: Number(feature?.properties?.longitude ?? 0),
            report_id: null,
            algae: null,
            waves: null,
            jellyfish: null,
            status_color: 'gray',
            main_icon: null,
            last_updated: null,
            confirmation_count: 0,
            exact_confirmation_count: 0,
            last_exact_confirmation_at: null,
            latest_observation_algae: null,
            latest_observation_waves: null,
            latest_observation_jellyfish: null,
            latest_observation_at: null,
            latest_observation_differs: false,
            algae_none_count: 0, algae_low_count: 0, algae_high_count: 0,
            waves_none_count: 0, waves_medium_count: 0, waves_high_count: 0,
            jellyfish_none_count: 0, jellyfish_low_count: 0, jellyfish_high_count: 0,
            beach_type: feature?.properties?.beach_type === 'pebble' ? 'pebble' : 'sand',
          })
        }
      }
      map.on('click', 'saved-polygons-fill', (event) => openSectorFromFeature(event.features?.[0]))
      map.on('click', 'sector-overview-points', (event) => openSectorFromFeature(event.features?.[0]))
      map.on('mouseenter', 'saved-polygons-fill', () => {
        if (!drawingModeRef.current) map.getCanvas().style.cursor = 'pointer'
      })
      map.on('mouseleave', 'saved-polygons-fill', () => {
        map.getCanvas().style.cursor = ''
      })

      map.addSource('editor-draft', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
      map.addLayer({ id: 'editor-draft-fill', type: 'fill', source: 'editor-draft', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#087f8c', 'fill-opacity': 0.25 } })
      map.addLayer({ id: 'editor-draft-line', type: 'line', source: 'editor-draft', paint: { 'line-color': '#087f8c', 'line-width': 3 } })
      map.addLayer({ id: 'editor-draft-points', type: 'circle', source: 'editor-draft', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 6, 'circle-color': '#ffffff', 'circle-stroke-color': '#087f8c', 'circle-stroke-width': 3 } })

      console.log(
        'Источник и слой секторов готовы'
      )
    })

    map.on('click', (event) => {
      // При открытой карточке любое касание свободной области карты
      // только закрывает карточку; карта не перемещается.
      if (!drawingModeRef.current && selectedSectorRef.current) {
        handleSelectSector(null)
        return
      }
      if (!drawingModeRef.current && filtersOpenRef.current) {
        const sectorHits = map.queryRenderedFeatures(event.point, { layers: ['saved-polygons-fill', 'sector-overview-points'] })
        if (sectorHits.length === 0) setFiltersOpen(false)
      }
      if (!drawingModeRef.current) return
      // Не добавляем вершину, если кликнули по уже существующей точке.
      const pointFeatures = map.queryRenderedFeatures(event.point, { layers: ['editor-draft-points'] })
      if (pointFeatures.length > 0) return
      const next: [number, number][] = [...draftVerticesRef.current, [event.lngLat.lng, event.lngLat.lat]]
      draftVerticesRef.current = next
      setDraftVertices(next)
    })

    // Перетаскивание уже созданных вершин чернового полигона.
    map.on('mousedown', 'editor-draft-points', (event) => {
      if (drawingModeRef.current) return
      const feature = map.queryRenderedFeatures(event.point, { layers: ['editor-draft-points'] })[0]
      const index = Number(feature?.properties?.index)
      if (!Number.isInteger(index) || index < 0 || index >= draftVerticesRef.current.length) return
      event.preventDefault()
      draggingVertexRef.current = index
      map.getCanvas().style.cursor = 'grabbing'
      map.dragPan.disable()
    })

    map.on('mousemove', (event) => {
      const index = draggingVertexRef.current
      if (index === null) return
      const next = [...draftVerticesRef.current]
      next[index] = [event.lngLat.lng, event.lngLat.lat]
      draftVerticesRef.current = next
      setDraftVertices(next)
    })

    const stopDraggingVertex = () => {
      if (draggingVertexRef.current === null) return
      draggingVertexRef.current = null
      map.getCanvas().style.cursor = ''
      map.dragPan.enable()
    }
    map.on('mouseup', stopDraggingVertex)
    map.on('mouseout', stopDraggingVertex)
    map.on('mouseenter', 'editor-draft-points', () => {
      if (draggingVertexRef.current === null) map.getCanvas().style.cursor = 'grab'
    })
    map.on('mouseleave', 'editor-draft-points', () => {
      if (draggingVertexRef.current === null) map.getCanvas().style.cursor = ''
    })

    /*
     * Сохраняем карту
     */

    mapRef.current = map

    /*
     * Удаляем карту при размонтировании
     */

    return () => {
      userLocationMarkerRef.current?.remove()
      userLocationMarkerRef.current = null
      map.remove()
      mapRef.current = null
    }
  }, [])

  /*
   * =====================================================
   * 3. ОБНОВЛЕНИЕ СОХРАНЁННЫХ ПОЛИГОНОВ НА КАРТЕ
   * =====================================================
   */

  useEffect(() => {
    let cancelled = false
    let attempts = 0
    let timer: ReturnType<typeof setInterval> | undefined

    const update = () => {
      if (cancelled) return false
      const map = mapRef.current
      if (!map) return false
      const source = map.getSource('saved-polygons') as maplibregl.GeoJSONSource | undefined
      if (!source) return false

      const features: Feature<Polygon>[] = savedGeometry.flatMap((sector) => {
        const status = sectorsRef.current.find((item) => item.sector_id === Number(sector.id))
        const beachType = status?.beach_type ?? sector.beach_type ?? 'sand'
        if (surfaceFilter !== 'all' && beachType !== surfaceFilter) return []
        if (status && !statusFilters.includes(status.status_color)) return []
        const geometry = parsePolygon(sector.geometry)
        if (!geometry) return []
        return [{
          type: 'Feature',
          properties: {
            sector_id: sector.id,
            name: sector.name,
            status_color: status?.status_color ?? 'gray',
            algae: status?.algae ?? null,
            waves: status?.waves ?? null,
            jellyfish: status?.jellyfish ?? null,
            latitude: status?.latitude ?? sector.latitude,
            longitude: status?.longitude ?? sector.longitude,
            beach_type: status?.beach_type ?? sector.beach_type ?? 'sand',
          },
          geometry,
        } as Feature<Polygon>]
      })
      source.setData({ type: 'FeatureCollection', features })

      // Для обзорного масштаба создаём ровно одну точку в центре каждого сектора.
      const overviewFeatures = features.map((feature) => {
        const ring = feature.geometry.coordinates[0] ?? []
        const vertices = ring.slice(0, -1)
        let twiceArea = 0
        let centerX = 0
        let centerY = 0
        for (let i = 0; i < vertices.length; i++) {
          const [x1, y1] = vertices[i]
          const [x2, y2] = vertices[(i + 1) % vertices.length]
          const cross = x1 * y2 - x2 * y1
          twiceArea += cross
          centerX += (x1 + x2) * cross
          centerY += (y1 + y2) * cross
        }
        const center = Math.abs(twiceArea) > 1e-12
          ? [centerX / (3 * twiceArea), centerY / (3 * twiceArea)]
          : vertices.reduce((sum, point) => [sum[0] + point[0] / vertices.length, sum[1] + point[1] / vertices.length], [0, 0])
        return {
          type: 'Feature' as const,
          properties: feature.properties,
          geometry: { type: 'Point' as const, coordinates: center },
        }
      })
      const overviewSource = map.getSource('sector-overview') as maplibregl.GeoJSONSource | undefined
      overviewSource?.setData({ type: 'FeatureCollection', features: overviewFeatures })
      console.log(`Загружено полигонов на карту: ${features.length}`)
      return true
    }

    if (!update()) {
      timer = setInterval(() => {
        attempts += 1
        if (update() || attempts >= 100) {
          if (timer) clearInterval(timer)
          if (attempts >= 100) console.warn('Не удалось найти источник saved-polygons на карте.')
        }
      }, 100)
    }

    return () => {
      cancelled = true
      if (timer) clearInterval(timer)
    }
  }, [savedGeometry, sectors, surfaceFilter, statusFilters])

  // При первом открытии показываем весь пляжный участок по геометрии секторов.
  // Небольшой дополнительный отступ оставляет за краями пляжей часть побережья.
  useEffect(() => {
    if (initialMapViewSetRef.current || savedGeometry.length === 0) return

    const map = mapRef.current
    if (!map) return

    const fitInitialView = () => {
      if (initialMapViewSetRef.current || !mapRef.current) return

      const bounds = new maplibregl.LngLatBounds()
      const extendCoordinates = (value: unknown): void => {
        if (
          Array.isArray(value) &&
          typeof value[0] === 'number' &&
          typeof value[1] === 'number'
        ) {
          bounds.extend([value[0], value[1]])
        } else if (Array.isArray(value)) {
          value.forEach(extendCoordinates)
        }
      }

      savedGeometry.forEach((sector) => {
        const geometry = parsePolygonOrMultiPolygon(sector.geometry)
        if (geometry) extendCoordinates(geometry.coordinates)
      })

      if (bounds.isEmpty()) return

      initialMapViewSetRef.current = true
      map.fitBounds(bounds, {
        padding: { top: 70, bottom: 90, left: 70, right: 70 },
        maxZoom: 10.8,
        duration: 0,
      })
    }

    if (map.isStyleLoaded()) {
      fitInitialView()
    } else {
      map.once('load', fitInitialView)
    }

    return () => {
      map.off('load', fitInitialView)
    }
  }, [savedGeometry])

  // Автоматически показываем точку только если разрешение уже было выдано ранее.
  // При первом посещении системный запрос не появляется — пользователь сам нажимает кнопку.
  useEffect(() => {
    if (!savedGeometry.length || !navigator.geolocation || !navigator.permissions?.query) return
    let cancelled = false
    navigator.permissions.query({ name: 'geolocation' }).then((permission) => {
      if (cancelled || permission.state !== 'granted') return
      navigator.geolocation.getCurrentPosition((position) => {
        if (cancelled) return
        const map = mapRef.current
        if (!map) return
        const coordinates: [number, number] = [
          position.coords.longitude,
          position.coords.latitude,
        ]
        // Не уводим карту Beach Map далеко от пляжей, если пользователь находится в другом регионе.
        if (map.getBounds().contains(coordinates)) {
          displayUserLocation(map, coordinates[0], coordinates[1], false)
        }
      }, () => undefined, {
        enableHighAccuracy: false,
        timeout: 10000,
        maximumAge: 60000,
      })
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [savedGeometry])

  useEffect(() => {
    drawingModeRef.current = drawingMode
  }, [drawingMode])

  useEffect(() => {
    draftVerticesRef.current = draftVertices
    const map = mapRef.current
    if (!map || !map.getSource('editor-draft')) return
    const canShowEditableDraft = editorMode === 'new' || editorMode === 'editing'
    const features: GeoJSON.Feature[] = []
    if (canShowEditableDraft) {
      draftVertices.forEach((coordinates, index) => {
        features.push({ type: 'Feature', properties: { index }, geometry: { type: 'Point', coordinates } })
      })
      if (draftVertices.length >= 3) {
        const ring = [...draftVertices, draftVertices[0]]
        features.push({ type: 'Feature', properties: { kind: 'polygon' }, geometry: { type: 'Polygon', coordinates: [ring] } })
      } else if (draftVertices.length >= 2) {
        features.push({ type: 'Feature', properties: { kind: 'line' }, geometry: { type: 'LineString', coordinates: draftVertices } })
      }
    }
    ;(map.getSource('editor-draft') as maplibregl.GeoJSONSource).setData({ type: 'FeatureCollection', features })
  }, [draftVertices, editorMode])

  function handleSelectSector(sector: Sector | null) {
    selectedSectorRef.current = sector
    setSelectedSector(sector)
    setRouteOptionsOpen(false)
    setReportAlgae(sector?.algae ?? 'none')
    setReportWaves(sector?.waves ?? 'none')
    setReportJellyfish(sector?.jellyfish ?? 'none')
    setReportMode('view')
    setReportMessage('')
    setMyReport(null)
    setCooldownUntil(null)
    setCooldownText('')
    setFiltersOpen(false)
    const cached = sector ? weatherCache.current.get(sector.sector_id) : undefined
    const cacheIsFresh = !!cached && Date.now() - cached.savedAt < 30 * 60 * 1000
    setSectorWeather(cacheIsFresh ? cached.value : null)
    setWeatherLoading(!!sector && !cacheIsFresh)
  }

  async function refreshSectorStatuses() {
    const { data, error } = await supabase
      .from('sector_card_details')
      .select('*')
      .order('sector_id')
    if (error) throw error
    const normalized: Sector[] = (data ?? []).map(normalizeSectorStatus)
    sectorsRef.current = normalized
    setSectors(normalized)
    setSelectedSector((current) => current
      ? normalized.find((item) => item.sector_id === current.sector_id) ?? current
      : null)
  }

  async function loadMySectorActivity(sectorId: number) {
    const { data: authData } = await supabase.auth.getUser()
    const userId = authData.user?.id
    if (!userId) { setMyReport(null); setCooldownUntil(null); return }
    const { data, error } = await supabase.rpc('get_my_sector_activity', { p_sector_id: sectorId })
    if (error) throw error
    const own = data?.[0] ?? null
    setMyReport(own?.report_id ? {
      id: Number(own.report_id),
      algae: own.algae,
      waves: own.waves,
      jellyfish: own.jellyfish,
      created_at: own.created_at,
    } : null)
    const until = own?.created_at ? new Date(own.created_at).getTime() + 5 * 60 * 1000 : 0
    setCooldownUntil(until > Date.now() ? until : null)
  }

  useEffect(() => {
    if (!selectedSector) return
    const timer = window.setTimeout(() => {
      void loadMySectorActivity(selectedSector.sector_id).catch(error => console.error('Не удалось загрузить ваши действия:', error))
    }, 0)
    return () => window.clearTimeout(timer)
  }, [selectedSector?.sector_id])

  useEffect(() => {
    if (!cooldownUntil) return
    const update = () => {
      const seconds = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000))
      if (!seconds) { setCooldownUntil(null); setCooldownText(''); return }
      setCooldownText(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`)
    }
    const initialTimer = window.setTimeout(update, 0)
    const timer = window.setInterval(update, 1000)
    return () => {
      window.clearTimeout(initialTimer)
      window.clearInterval(timer)
    }
  }, [cooldownUntil])

  async function handleSubmitReport() {
    if (!selectedSector || reportBusy || cooldownUntil) return
    setReviewReportOpen(false)
    setReportBusy(true); setReportMessage('')
    try {
      const { error } = await supabase.rpc('submit_beach_report', { p_sector_id: selectedSector.sector_id, p_algae: reportAlgae, p_waves: reportWaves, p_jellyfish: reportJellyfish })
      if (error) {
        if (error.message.includes('Report cooldown')) throw new Error('Повторно отправить отчёт по этому сектору можно через 5 минут после предыдущего.')
        if (error.message.includes('Report rate limit')) throw new Error('Достигнут лимит: не более 5 отчётов в час.')
        throw error
      }
      await refreshSectorStatuses()
      await loadMySectorActivity(selectedSector.sector_id)
      setReportMode('view'); setReviewReportOpen(false); setReportMessage('Спасибо за ваш отчёт!')
    } catch (e) { setReportMessage(e instanceof Error ? e.message : 'Не удалось отправить отчёт.') }
    finally { setReportBusy(false) }
  }

  async function handleConfirmReport() {
    if (!selectedSector || reportBusy || hasDraftChanges || cooldownUntil) return
    setReportBusy(true); setReportMessage('')
    try {
      const { error } = await supabase.rpc('submit_beach_report', {
        p_sector_id: selectedSector.sector_id,
        p_algae: selectedSector.algae ?? 'none',
        p_waves: selectedSector.waves ?? 'none',
        p_jellyfish: selectedSector.jellyfish ?? 'none',
      })
      if (error) {
        if (error.message.includes('Report cooldown')) throw new Error('Повторно отправить отчёт по этому сектору можно через 5 минут после предыдущего.')
        if (error.message.includes('Report rate limit')) throw new Error('Достигнут лимит: не более 5 отчётов в час.')
        throw error
      }
      await refreshSectorStatuses()
      await loadMySectorActivity(selectedSector.sector_id)
      setReportMessage('Спасибо! Вы подтвердили текущее состояние пляжа.')
    } catch (e) { setReportMessage(e instanceof Error ? e.message : 'Не удалось подтвердить состояние.') }
    finally { setReportBusy(false) }
  }

  async function handleAdminLogin() {
    setAuthBusy(true); setAdminMessage('')
    try { await signInBeachMapAdmin(email, password); setAdmin(true); setPassword(''); setAdminMessage('Вход выполнен. Права администратора подтверждены.') }
    catch (e) { setAdmin(false); setAdminMessage(e instanceof Error ? e.message : 'Не удалось войти') }
    finally { setAuthBusy(false) }
  }

  async function handleAdminLogout() {
    await signOutBeachMapAdmin(); setAdmin(false); setEditorMode('idle'); setSelectedSavedSector(null); setEditingId(null); setDrawingMode(false); setDraftVertices([]); draftVerticesRef.current = []; setAdminMessage('Вы вышли из аккаунта администратора.')
  }

  function resetEditorToList(message = '') {
    setEditorMode('idle')
    setDrawingMode(false)
    setEditingId(null)
    setSelectedSavedSector(null)
    setDraftVertices([])
    draftVerticesRef.current = []
    setSectorName('')
    setAccessName('')
    setAdminMessage(message)
  }

  function beginNewSector() {
    setEditorMode('new')
    setSelectedSavedSector(null)
    setEditingId(null)
    setSectorName('')
    setAccessName('')
    setBeachType('sand')
    setDraftVertices([])
    draftVerticesRef.current = []
    setDrawingMode(true)
    setAdminMessage('Новый сектор: нажимайте на карту, чтобы поставить вершины.')
  }

  function selectSavedSector(sector: SavedSector) {
    setSelectedSavedSector(sector)
    setEditorMode('selected')
    setEditingId(sector.id)
    setSectorName(sector.name)
    setAccessName(sector.access_name ?? '')
    setBeachType(sector.beach_type ?? 'sand')
    setDrawingMode(false)
    setDraftVertices([])
    draftVerticesRef.current = []
    setAdminMessage(`Выбран сектор #${sector.id}. Нажмите «Редактировать», чтобы перемещать вершины.`)
    const geometry = parsePolygon(sector.geometry)
    const coords = geometry?.coordinates[0] as Position[] | undefined
    const map = mapRef.current
    if (map && coords?.length) {
      const first = coords[0]
      map.flyTo({ center: [Number(first[0]), Number(first[1])], zoom: Math.max(map.getZoom(), 14) })
    }
  }

  function beginEditingSelected() {
    const sector = selectedSavedSector
    if (!sector) return
    const geometry = parsePolygon(sector.geometry)
    if (!geometry?.coordinates[0]) { setAdminMessage('У этого сектора нет сохранённого полигона.'); return }
    const ring = geometry.coordinates[0] as Position[]
    const openRing = ring.length > 1 ? ring.slice(0, -1) : ring
    const vertices: [number, number][] = openRing.map((pos) => [Number(pos[0]), Number(pos[1])])
    setDraftVertices(vertices)
    draftVerticesRef.current = vertices
    setEditingId(sector.id)
    setEditorMode('editing')
    setDrawingMode(false)
    setAdminMessage(`Редактируется сектор #${sector.id}. Перетаскивайте белые вершины.`)
  }

  async function handleSaveSector() {
    if (!admin) { setAdminMessage('Войдите как администратор.'); return }
    if (!sectorName.trim()) { setAdminMessage('Введите название сектора.'); return }
    if (draftVertices.length < 3) { setAdminMessage('Для полигона нужно минимум 3 точки.'); return }
    const ring: [number, number][] = [...draftVertices, draftVertices[0]]
    setSaving(true); setAdminMessage('Сохраняю полигон в Supabase…')
    try {
      const polygon: Polygon = { type: 'Polygon', coordinates: [ring] }
      const id = await saveBeachSector({ id: editorMode === 'editing' ? editingId : null, name: sectorName.trim(), accessName: accessName.trim() || null, beachType, polygon })
      const geometry = await loadActiveSectorGeometries()
      setSavedGeometry(geometry)
      resetEditorToList(`Сектор #${id} сохранён. Вы вернулись к списку секторов.`)
    } catch (e) { setAdminMessage(e instanceof Error ? e.message : 'Ошибка сохранения') }
    finally { setSaving(false) }
  }

  async function handleDeleteSector() {
    if (editorMode === 'new') {
      resetEditorToList('Создание нового сектора отменено.')
      return
    }
    const sector = selectedSavedSector
    if (!sector || !admin) return
    if (!window.confirm(`Удалить сектор «${sector.name}» (#${sector.id})? Он будет деактивирован и исчезнет с публичной карты.`)) return
    setSaving(true)
    try {
      await deactivateBeachSector(sector.id)
      const geometry = await loadActiveSectorGeometries()
      setSavedGeometry(geometry)
      resetEditorToList(`Сектор #${sector.id} удалён с публичной карты.`)
    } catch (e) { setAdminMessage(e instanceof Error ? e.message : 'Не удалось удалить сектор') }
    finally { setSaving(false) }
  }

  function exportDraftGeoJSON() {
    const features: Feature<Polygon>[] =
      (editorMode === 'new' || editorMode === 'editing') && draftVertices.length >= 3
        ? [{
            type: 'Feature',
            properties: { name: sectorName || 'Новый сектор', id: editingId },
            geometry: { type: 'Polygon', coordinates: [[...draftVertices, draftVertices[0]]] },
          }]
        : savedGeometry.flatMap((sector) => {
            const geometry = parsePolygon(sector.geometry)
            return geometry ? [{
              type: 'Feature' as const,
              properties: { id: sector.id, name: sector.name, access_name: sector.access_name },
              geometry,
            }] : []
          })
    if (!features.length) { window.alert('Нет полигонов для экспорта.'); return }
    const geojson = { type: 'FeatureCollection', features }
    const blob = new Blob([JSON.stringify(geojson, null, 2)], { type: 'application/geo+json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'new-beach-sector.geojson'
    link.click()
    URL.revokeObjectURL(url)
  }

  /*
   * =====================================================
   * 4. ИНТЕРФЕЙС
   * =====================================================
   */

  return (
    <div className="app">

      {isAdminRoute && (
        <div className="editor-toolbar">
          <button onClick={() => { if (editorOpen) resetEditorToList(); setEditorOpen(!editorOpen); setDrawingMode(false) }}> {editorOpen ? 'Закрыть редактор' : 'Редактор секторов'} </button>
          {editorOpen && <div className="editor-panel">
            {!admin ? <>
              <strong>Вход администратора</strong>
              <label>Email<input type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="username" /></label>
              <label>Пароль<input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" /></label>
              <button onClick={() => void handleAdminLogin()} disabled={authBusy}>{authBusy ? 'Входим…' : 'Войти'}</button>
              <small>Рисование и сохранение доступны только аккаунту, добавленному в beach_map_admins.</small>
            </> : <>
              <div className="editor-admin-row"><strong>Редактор секторов</strong><button onClick={() => void handleAdminLogout()}>Выйти</button></div>
              {editorMode === 'idle' && <>
                <button onClick={beginNewSector}>Новый сектор</button>
                <button onClick={exportDraftGeoJSON}>Скачать GeoJSON</button>
                <strong>Сохранённые секторы</strong>
                {savedGeometry.length === 0 && <small>Пока нет секторов с геометрией.</small>}
                <div className="saved-sector-list">{savedGeometry.map(sector => <button key={sector.id} onClick={() => selectSavedSector(sector)}>#{sector.id} · {sector.name}</button>)}</div>
              </>}
              {editorMode === 'new' && <>
                <strong>Новый сектор</strong>
                <label>Название сектора *<input value={sectorName} onChange={e => setSectorName(e.target.value)} placeholder="Например, Центральный пляж" required /></label>
                <label>Название проезда (необязательно)<input value={accessName} onChange={e => setAccessName(e.target.value)} placeholder="Например, Центральный" /></label>
                <label>Тип пляжа<select value={beachType} onChange={e => setBeachType(e.target.value as 'sand' | 'pebble')}><option value="sand">Песчаный</option><option value="pebble">Галечный</option></select></label>
                <p>Точек: {draftVertices.length}. Нажимайте на карту, чтобы добавлять вершины.</p>
                <button onClick={() => setDrawingMode(!drawingMode)} className={drawingMode ? 'active' : ''}>{drawingMode ? 'Добавление точек включено' : 'Добавлять точки'}</button>
                <button onClick={() => setDraftVertices(v => { const next = v.slice(0, -1); draftVerticesRef.current = next; return next })} disabled={!draftVertices.length}>Убрать последнюю точку</button>
                <button onClick={() => void handleSaveSector()} disabled={saving}>{saving ? 'Сохраняю…' : 'Сохранить сектор'}</button>
                <button onClick={() => handleDeleteSector()} disabled={saving}>Удалить сектор</button>
              </>}
              {editorMode === 'selected' && selectedSavedSector && <>
                <strong>Выбран сектор #{selectedSavedSector.id}</strong>
                <p>{selectedSavedSector.name}</p>
                <button onClick={beginEditingSelected}>Редактировать</button>
                <button onClick={() => handleDeleteSector()} disabled={saving}>Удалить сектор</button>
                <button onClick={() => resetEditorToList()}>Назад к списку</button>
              </>}
              {editorMode === 'editing' && <>
                <strong>Редактирование сектора #{editingId}</strong>
                <label>Название сектора *<input value={sectorName} onChange={e => setSectorName(e.target.value)} required /></label>
                <label>Название проезда (необязательно)<input value={accessName} onChange={e => setAccessName(e.target.value)} /></label>
                <label>Тип пляжа<select value={beachType} onChange={e => setBeachType(e.target.value as 'sand' | 'pebble')}><option value="sand">Песчаный</option><option value="pebble">Галечный</option></select></label>
                <p>Точек: {draftVertices.length}. Перетаскивайте белые вершины для изменения границ.</p>
                <button onClick={() => void handleSaveSector()} disabled={saving}>{saving ? 'Сохраняю…' : 'Сохранить'}</button>
                <button onClick={() => handleDeleteSector()} disabled={saving}>Удалить сектор</button>
                <button onClick={() => selectSavedSector(selectedSavedSector!)} disabled={saving}>Отмена редактирования</button>
              </>}
            </>}
            {adminMessage && <p className="editor-message" role="status">{adminMessage}</p>}
          </div>}
        </div>
      )}
      {!isAdminRoute && (
        <div className="map-brand" aria-label="Beach Map — состояние пляжей сегодня">
          <span className="map-brand-mark" aria-hidden="true">
            <svg viewBox="0 0 40 40" fill="none">
              <path d="M5 22c5-5 9-5 14 0s9 5 16 0" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round"/>
              <path d="M5 29c5-5 9-5 14 0s9 5 16 0" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" opacity=".55"/>
            </svg>
          </span>
          <span className="map-brand-copy">
            <h1>Beach Map</h1>
            <span>Пляжи и море сегодня</span>
          </span>
        </div>
      )}
      <main
        className="map-container"
        ref={mapContainer}
      />

      {selectedSector && (
        <div className="sector-panel" role="dialog" aria-label={'Состояние пляжа: ' + selectedSector.name}>
          <div className="sector-panel-scroll">
            <div className="sector-panel-content" style={{ '--sector-photo-url': `url("${getBeachPhotoPath(selectedSector)}")` } as CSSProperties}>
          {reportMode === 'view' ? <>
            <div
              className="beach-photo"
              role="img"
              aria-label={selectedSector.status_color === 'gray' ? 'Море, актуальных данных о пляже нет. Прокручивайте карточку, чтобы посмотреть подробности; потяните вниз от верхней границы, чтобы закрыть её.' : 'Фотография пляжа. Прокручивайте карточку для просмотра подробностей; потяните вниз от верхней границы, чтобы закрыть её.'}
              style={{ backgroundImage: `url("${getBeachPhotoPath(selectedSector)}")` }}
            >
              <div className="beach-photo-topline">
                <div className={'beach-photo-status status-' + selectedSector.status_color}>{getMainStatusText(selectedSector)}</div>
                <button className="close-button" aria-label="Закрыть карточку" onClick={() => handleSelectSector(null)}>×</button>
              </div>
              <div className="beach-photo-overlay">
                <div className="beach-photo-place">
                  <h2>{selectedSector.name}</h2>
                  <button
                    type="button"
                    className="beach-route-icon"
                    onClick={() => { setCoordinatesCopied(false); setRouteOptionsOpen(true) }}
                    aria-label="Маршрут и координаты"
                    title="Маршрут и координаты"
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" />
                      <circle cx="12" cy="10" r="2.5" />
                    </svg>
                  </button>
                </div>
                <span className="beach-photo-type">{selectedSector.beach_type === 'pebble' ? 'Галечный пляж' : 'Песчаный пляж'}{selectedSector.access_name ? ' · ' + selectedSector.access_name : ''}</span>
                <div className="beach-photo-meta">
                  <div className="beach-weather-summary" aria-label={sectorWeather ? `Температура воздуха ${sectorWeather.temperature} градусов` : 'Погода загружается или временно недоступна'}>
                    <span className="beach-weather-icon" aria-hidden="true">{sectorWeather ? <WeatherIcon code={sectorWeather.weatherCode} /> : <span className="weather-loading-mark" />}</span>
                    <span className="beach-weather-reading">
                      <strong>{sectorWeather ? `${sectorWeather.temperature}°` : '—°'}</strong>
                      <small>{sectorWeather ? getWeatherDescription(sectorWeather.weatherCode) : weatherLoading ? 'Загрузка погоды' : 'Погода недоступна'}</small>
                    </span>
                  </div>
                  <div className="beach-photo-updated">
                    <span>{selectedSector.exact_confirmation_count > 0 ? formatPeopleCount(selectedSector.exact_confirmation_count) : 'Пока нет подтверждений текущего состояния'}</span>
                    {formatTime(selectedSector.last_exact_confirmation_at) && <small>Последнее подтверждение · {formatTime(selectedSector.last_exact_confirmation_at)}</small>}
                  </div>
                </div>
              </div>
            </div>
            {routeOptionsOpen && createPortal(
              <div className="route-options-backdrop" role="presentation" onClick={() => setRouteOptionsOpen(false)}>
                <section className="route-options-dialog" role="dialog" aria-modal="true" aria-labelledby="route-options-title" onClick={event => event.stopPropagation()}>
                  <button type="button" className="route-options-close" aria-label="Закрыть" onClick={() => setRouteOptionsOpen(false)}>×</button>
                  <h3 id="route-options-title">Как добраться</h3>
                  <p>{selectedSector.name}</p>
                  <a
                    className="route-option-button route-option-primary"
                    href={`https://yandex.ru/maps/?rtext=~${selectedSector.latitude},${selectedSector.longitude}&rtt=auto`}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => setRouteOptionsOpen(false)}
                  >
                    <span aria-hidden="true">↗</span> Построить маршрут в Яндекс Картах
                  </a>
                  <button
                    type="button"
                    className="route-option-button route-option-secondary"
                    onClick={() => void copySectorCoordinates(selectedSector.latitude, selectedSector.longitude)}
                  >
                    <span aria-hidden="true">▢</span> {coordinatesCopied ? 'Координаты скопированы' : 'Скопировать координаты'}
                  </button>
                  <small>{selectedSector.latitude.toFixed(6)}, {selectedSector.longitude.toFixed(6)}</small>
                </section>
              </div>,
              document.body
            )}
            {selectedSector.latest_observation_differs && (
              <section className="latest-observation" aria-label="Новое наблюдение">
                <div className="latest-observation-heading">
                  <strong>Новое наблюдение</strong>
                  {formatTime(selectedSector.latest_observation_at) && <small>{formatTime(selectedSector.latest_observation_at)}</small>}
                </div>
                <p>
                  Водоросли: {getConditionLabel('algae', selectedSector.latest_observation_algae)}
                  {' · '}Волны: {getConditionLabel('waves', selectedSector.latest_observation_waves)}
                  {' · '}Медузы: {getConditionLabel('jellyfish', selectedSector.latest_observation_jellyfish)}
                </p>
              </section>
            )}
            <div className="sector-condition-heading">
              <div>
                <h3>Состояние пляжа</h3>
              </div>
              <small>Нажмите «Изменить состояние», чтобы отправить свой отчёт</small>
            </div>
            <div className="condition-selector condition-selector-readonly">
              {([
                { key: 'algae', title: 'Водоросли', value: selectedSector.algae, options: { none: 'Нет', low: 'Мало', high: 'Много' } },
                { key: 'waves', title: 'Волны', value: selectedSector.waves, options: { none: 'Нет', medium: 'Средние', high: 'Большие' } },
                { key: 'jellyfish', title: 'Медузы', value: selectedSector.jellyfish, options: { none: 'Нет', low: 'Мало', high: 'Много' } },
              ] as const).map(item => (
                <div className={`condition-summary-card condition-summary-${item.key}`} key={item.key}>
                  <span className="condition-summary-icon" aria-hidden="true">
                    {item.key === 'algae' ? (
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20.5 3.5C12 3.5 5 7 5 14a6.5 6.5 0 0 0 6.5 6.5C18.5 20.5 20.5 12 20.5 3.5Z"/><path d="M3.5 21c3-5 7-8 12-11"/></svg>
                    ) : item.key === 'waves' ? (
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 9c2.4 0 2.4-2 4.8-2s2.4 2 4.8 2 2.4-2 4.8-2 2.4 2 4.8 2"/><path d="M2.5 15c2.4 0 2.4-2 4.8-2s2.4 2 4.8 2 2.4-2 4.8-2 2.4 2 4.8 2"/><path d="M5 19h14"/></svg>
                    ) : (
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3.5c-4.1 0-7 3.2-7 7.1 0 2.3 1 4.2 2.6 5.4 1.3 1 2.9 1.5 4.4 1.5s3.1-.5 4.4-1.5c1.6-1.2 2.6-3.1 2.6-5.4 0-3.9-2.9-7.1-7-7.1Z"/><path d="m8 17.2-1 3M12 17.7v3.8M16 17.2l1 3M8 7.5c1.3 1 2.1 1.1 4 .3s2.7-.7 4 0"/></svg>
                    )}
                  </span>
                  <strong>{item.title}</strong>
                  <span className="condition-summary-value">{item.value ? item.options[item.value as keyof typeof item.options] : 'Нет данных'}</span>
                </div>
              ))}
            </div>
            <div className="sector-actions sector-actions-report">
              <button type="button" className="report-edit-action report-edit-primary" onClick={() => { setReportMode('edit'); setReportMessage(''); setReviewReportOpen(false) }} disabled={reportBusy || !!cooldownUntil}>
                <span aria-hidden="true">✎</span> Изменить состояние
              </button>
              <button className="report-confirm report-confirm-secondary" onClick={() => void handleConfirmReport()} disabled={reportBusy || hasDraftChanges || !!cooldownUntil}>{reportBusy ? 'Отправляем…' : 'Подтвердить состояние'}</button>
            </div>
            {cooldownUntil && <p className="cooldown-message">{'Новый отчёт можно отправить через ' + (cooldownText || '5:00') + '.'}</p>}
            {reportMessage && <p className="report-message" role="status">{reportMessage}</p>}
            <section className="sector-extra-section sector-gallery-placeholder">
              <div className="sector-section-heading"><h3>Фото посетителей</h3><small>Галерея</small></div>
              <div className="sector-gallery-empty"><span aria-hidden="true">▧</span><p>Здесь появятся фотографии этого участка пляжа</p></div>
            </section>
          </> : <div className="report-form">
            <div className="edit-mode-heading"><h3>{myReport ? 'Изменить мой отчёт' : 'Сообщить о состоянии'}</h3><button type="button" className="text-action" onClick={() => { setReportMode('view'); setReportMessage('') }}>Назад</button></div>
            <p className="report-hint">Как сейчас выглядит море?</p>
            <div className="report-group"><div className="report-group-title">🌿 Водоросли</div><div className="report-options">{[{value:'none',label:'Нет',icon:'🌊'},{value:'low',label:'Мало',icon:'🌿'},{value:'high',label:'Много',icon:'🌱'}].map(o => <button key={o.value} type="button" className={reportAlgae === o.value ? 'report-option selected' : 'report-option'} aria-pressed={reportAlgae === o.value} onClick={() => setReportAlgae(o.value)}><span className="report-option-image">{o.icon}</span><span>{o.label}</span>{reportAlgae === o.value && <span className="report-option-check">✓</span>}</button>)}</div></div>
            <div className="report-group"><div className="report-group-title">🌊 Волны</div><div className="report-options">{[{value:'none',label:'Нет',icon:'🏖️'},{value:'medium',label:'Средние',icon:'🌊'},{value:'high',label:'Большие',icon:'🌊'}].map(o => <button key={o.value} type="button" className={reportWaves === o.value ? 'report-option selected' : 'report-option'} aria-pressed={reportWaves === o.value} onClick={() => setReportWaves(o.value)}><span className="report-option-image">{o.icon}</span><span>{o.label}</span>{reportWaves === o.value && <span className="report-option-check">✓</span>}</button>)}</div></div>
            <div className="report-group"><div className="report-group-title">🪼 Медузы</div><div className="report-options">{[{value:'none',label:'Нет',icon:'🌊'},{value:'low',label:'Мало',icon:'🪼'},{value:'high',label:'Много',icon:'🪼'}].map(o => <button key={o.value} type="button" className={reportJellyfish === o.value ? 'report-option selected' : 'report-option'} aria-pressed={reportJellyfish === o.value} onClick={() => setReportJellyfish(o.value)}><span className="report-option-image">{o.icon}</span><span>{o.label}</span>{reportJellyfish === o.value && <span className="report-option-check">✓</span>}</button>)}</div></div>
            <button className="report-submit" onClick={() => setReviewReportOpen(true)} disabled={reportBusy || !!cooldownUntil}>{myReport ? 'Проверить изменения' : 'Проверить отчёт'} <span aria-hidden="true">→</span></button>
            <button type="button" className="report-form-cancel" onClick={() => { setReportMode('view'); setReportMessage(''); setReviewReportOpen(false) }} disabled={reportBusy}>Отмена</button>
            {cooldownUntil && <p className="cooldown-message">Повторно отправить отчёт можно через {cooldownText || '5:00'}.</p>}
            {reportMessage && <p className="report-message" role="status">{reportMessage}</p>}
          </div>}
            </div>
          </div>
        </div>
      )}
      {reviewReportOpen && selectedSector && (
        <div className="report-review-backdrop" role="presentation" onClick={() => setReviewReportOpen(false)}>
          <section className="report-review-dialog" role="dialog" aria-modal="true" aria-labelledby="report-review-title" onClick={event => event.stopPropagation()}>
            <h3 id="report-review-title">Проверьте ваш отчёт</h3>
            <p>Перед отправкой проверьте все три показателя.</p>
            {([
              { label: 'Водоросли', value: reportAlgae, original: selectedSector.algae ?? 'none', names: { none: 'Нет водорослей', low: 'Мало водорослей', high: 'Много водорослей' } },
              { label: 'Волны', value: reportWaves, original: selectedSector.waves ?? 'none', names: { none: 'Нет волн', medium: 'Средние волны', high: 'Большие волны' } },
              { label: 'Медузы', value: reportJellyfish, original: selectedSector.jellyfish ?? 'none', names: { none: 'Нет медуз', low: 'Мало медуз', high: 'Много медуз' } },
            ] as const).map(item => (
              <div className="report-review-row" key={item.label}>
                <strong>{item.label}</strong>
                <span>{item.names[item.value as keyof typeof item.names]}</span>
                <small className={item.value !== item.original ? 'is-changed' : ''}>{item.value !== item.original ? 'Изменено' : 'Без изменений'}</small>
              </div>
            ))}
            <p className="report-review-note">Все три показателя будут отправлены, включая те, которые вы не меняли.</p>
            <div className="report-review-actions">
              <button type="button" className="report-review-cancel" onClick={() => setReviewReportOpen(false)}>Отменить</button>
              <button type="button" className="report-review-confirm" disabled={reportBusy} onClick={() => void handleSubmitReport()}>{reportBusy ? 'Отправляем…' : 'Подтвердить и отправить'}</button>
            </div>
          </section>
        </div>
      )}

      {!selectedSector && (
        <footer className={filtersOpen ? 'footer filters-open' : 'footer'}>
          {filtersOpen && (
            <>
              <div className="filter-drag-handle" onPointerDown={handleFilterDragStart} onPointerMove={handleFilterDragMove} onPointerUp={handleFilterDragEnd} onPointerCancel={handleFilterDragEnd} role="button" aria-label="Потяните вниз, чтобы закрыть подбор пляжа"><span /></div>
              <div className="beach-finder-heading">
                <strong>Найти подходящий пляж</strong>
                <span>Выберите тип пляжа и состояние моря</span>
              </div>
              <div className="footer-legend">
                <div className="footer-status-filters">
                  <button type="button" aria-pressed={statusFilters.length === 4} className={statusFilters.length === 4 ? 'footer-filter footer-filter-all active' : 'footer-filter footer-filter-all'} onClick={() => setStatusFilters(['green','yellow','red','gray'])}>Все состояния</button>
                  {([{value:'green',label:'Отличные'},{value:'yellow',label:'Средние'},{value:'red',label:'Плохие'},{value:'gray',label:'Нет данных'}] as const).map(item => <button key={item.value} type="button" aria-pressed={statusFilters.includes(item.value)} className={statusFilters.includes(item.value) ? 'footer-filter active' : 'footer-filter'} onClick={() => setStatusFilters(current => current.length === 4 ? [item.value] : current.includes(item.value) ? (current.length === 1 ? ['green','yellow','red','gray'] : current.filter(value => value !== item.value)) : [...current,item.value])}><span className={'status-dot status-dot-' + item.value} aria-hidden="true" />{item.label}</button>)}
                </div>
                <div className="footer-surfaces">{([{value:'all',label:'Любой тип'},{value:'sand',label:'Песок'},{value:'pebble',label:'Галька'}] as const).map(item => <button key={item.value} type="button" aria-pressed={surfaceFilter===item.value} className={surfaceFilter===item.value?'active':''} onClick={() => setSurfaceFilter(item.value)}>{item.label}</button>)}</div>
                <small className={visibleSectors.length === 0 ? 'filter-results empty' : 'filter-results'}>{visibleSectors.length === 0 ? 'Нет пляжей с такими условиями' : `Подходящих пляжей: ${visibleSectors.length}`}</small>
              </div>
              <div className="finder-search-actions">
                <button type="button" className="finder-primary" onClick={() => findNearestBeach(true)} disabled={searchBusy || visibleSectors.length === 0}>{searchBusy ? 'Ищем…' : 'Найти ближайший подходящий пляж'}</button>
                {hasActiveFilters && <button type="button" className="finder-secondary" onClick={() => findNearestBeach(false)} disabled={searchBusy}>Найти ближайший без ограничений</button>}
                <button type="button" className="finder-reset" onClick={resetFilters} disabled={!hasActiveFilters}>Сбросить условия</button>
              </div>
            </>
          )}
          {!filtersOpen && (
            <div className="finder-compact-actions">
              <button type="button" className="finder-nearest-button" onClick={() => findNearestBeach(false)} disabled={searchBusy}>{searchBusy ? 'Ищем пляж…' : 'Ближайший пляж'}</button>
              <button type="button" className="finder-open-button" onClick={() => { setSearchMessage(''); setFiltersOpen(true) }} aria-expanded="false">
                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 6h16M7 12h10m-7 6h4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
                <span>Подобрать пляж</span>
                {hasActiveFilters && <i aria-label="Условия выбраны" />}
              </button>
            </div>
          )}
          {searchMessage && <p className="finder-message" role="status">{searchMessage}</p>}
        </footer>
      )}

    </div>
  )
}

export default App
