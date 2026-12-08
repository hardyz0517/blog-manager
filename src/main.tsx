import React from 'react'
import { createRoot } from 'react-dom/client'
import * as Tooltip from '@radix-ui/react-tooltip'
import 'react-diff-view/style/index.css'
import 'overlayscrollbars/overlayscrollbars.css'
import './styles/app.css'
import { App } from './app/App'

createRoot(document.getElementById('root')!).render(
  <React.StrictMode><Tooltip.Provider delayDuration={450}><App /></Tooltip.Provider></React.StrictMode>,
)
