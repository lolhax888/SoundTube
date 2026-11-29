import React from 'react'
import { createRoot } from 'react-dom/client'
import PrivacyGate from './components/PrivacyGate'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <PrivacyGate />
  </React.StrictMode>,
)
