import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import diraflowLogo from './assets/Diraflow-MediaAI-logo.png'
import lewishamLogo from './assets/Lewisham-Multi-Solutions-Ltd-logo-transparent.png'

import podcastDiscussionImage from './assets/01-ai-podcast-public-discussion.jpg'
import aiReceptionistImage from './assets/02-ai-receptionist.jpg'
import creatorStudioImage from './assets/03-creator-content-studio.jpg'
import presenterVoiceImage from './assets/04-ai-presenter-voice.jpg'
import liveNewsImage from './assets/05-live-news-communication.jpg'
import voiceMediaImage from './assets/06-voice-media-assets.jpg'
import licensedTalentImage from './assets/07-licensed-talent-marketplace.jpg'
import distributionAgentImage from './assets/08-distribution-agent.jpg'
import royaltyManagementImage from './assets/09-monetisation-royalty-management.jpg'
import analyticsPerformanceImage from './assets/10-analytics-performance.jpg'
import './App.css'

import VideoStudio from './assets/VideoStudio.jsx'
import ActorsWorkspace from './ActorsWorkspace.jsx'
import {
  DocumentJobError,
  fetchJsonWithTimeout,
  pollDocumentJob,
} from './document-processing-client.js'
import { getProductionJobDetail } from './production-job-detail.js'
const API_BASE_URL = (import.meta.env.VITE_API_URL || 'http://localhost:5000').replace(/\/+$/, '')
const productionLanguages = [
  ['english', 'English'],
  ['yoruba', 'Yoruba'],
  ['hausa', 'Hausa'],
  ['igbo', 'Igbo'],
  ['swahili', 'Swahili'],
  ['twi', 'Twi'],
  ['luganda', 'Luganda'],
  ['fulfulde', 'Fulfulde'],
  ['luo', 'Luo'],
]
const visualAssetMimeTypes = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
])

function formatRuntime(seconds) {
  const runtime = Number(seconds)
  if (!Number.isFinite(runtime) || runtime < 0) return '—';

  const totalMilliseconds = Math.round(runtime * 1000)
  const totalWholeSeconds = Math.floor(totalMilliseconds / 1000)
  const hours = Math.floor(totalWholeSeconds / 3600)
  const minutes = Math.floor((totalWholeSeconds % 3600) / 60)
  const secondsWhole = Math.floor((totalMilliseconds % 60000) / 1000)
  const milliseconds = totalMilliseconds % 1000
  const remainingSeconds = milliseconds
    ? `${String(secondsWhole).padStart(2, '0')}.${String(milliseconds).padStart(3, '0').replace(/0+$/, '')}`
    : String(secondsWhole).padStart(2, '0')

  return hours > 0
    ? `${hours}h ${minutes}m ${remainingSeconds}s`
    : `${minutes}m ${remainingSeconds}s`
}

function getMacusCommercialPolicy(programmeDurationSeconds, commercialCount, commercialDurationSeconds) {
  const programmeSeconds = Number(programmeDurationSeconds)
  const count = Number(commercialCount) || 0
  const commercialSeconds = Number(commercialDurationSeconds) || 0
  let maxCommercials = null

  if (programmeSeconds >= 5 * 60 && programmeSeconds < 15 * 60) {
    maxCommercials = 1
  } else if (programmeSeconds >= 15 * 60 && programmeSeconds < 30 * 60) {
    maxCommercials = 2
  } else if (programmeSeconds >= 30 * 60 && programmeSeconds <= 45 * 60) {
    maxCommercials = 3
  }

  const tooMany = maxCommercials !== null && count > maxCommercials
  const commercialDurationExceeded =
    programmeSeconds >= 30 * 60 &&
    programmeSeconds <= 45 * 60 &&
    commercialSeconds > 15 * 60

  let message = ''
  if (tooMany) {
    message = `A ${formatRuntime(programmeSeconds)} programme may include no more than ${maxCommercials} advertisement(s).`
  } else if (commercialDurationExceeded) {
    message = 'For a 30–45-minute programme, combined advertisement duration cannot exceed 15 minutes.'
  }

  return {
    maxCommercials,
    tooMany,
    commercialDurationExceeded,
    valid: !tooMany && !commercialDurationExceeded,
    message,
  }
}
function zonedDateTimeToIso(dateValue, timeValue, timeZone) {
  const dateParts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue || '')
  const timeParts = /^(\d{2}):(\d{2})$/.exec(timeValue || '')

  if (!dateParts || !timeParts) {
    throw new Error('Enter a valid publication date and time.')
  }

  const [, yearText, monthText, dayText] = dateParts
  const [, hourText, minuteText] = timeParts
  const desired = {
    year: Number(yearText),
    month: Number(monthText),
    day: Number(dayText),
    hour: Number(hourText),
    minute: Number(minuteText),
  }

  const desiredUtc = Date.UTC(
    desired.year, desired.month - 1, desired.day,
    desired.hour, desired.minute, 0
  )

  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })

  let guess = desiredUtc

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const parts = Object.fromEntries(
      formatter.formatToParts(new Date(guess))
        .filter((part) => part.type !== 'literal')
        .map((part) => [part.type, Number(part.value)])
    )

    const representedUtc = Date.UTC(
      parts.year, parts.month - 1, parts.day,
      parts.hour, parts.minute, parts.second
    )

    const difference = desiredUtc - representedUtc
    if (difference === 0) break
    guess += difference
  }

  const check = Object.fromEntries(
    formatter.formatToParts(new Date(guess))
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, Number(part.value)])
  )

  if (
    check.year !== desired.year ||
    check.month !== desired.month ||
    check.day !== desired.day ||
    check.hour !== desired.hour ||
    check.minute !== desired.minute
  ) {
    throw new Error(
      'That local time does not exist in the selected timezone because of a clock change. Choose another time.'
    )
  }

  return new Date(guess).toISOString()
}

const navigation = [
  { label: 'Dashboard', icon: 'dashboard' },
  { label: 'Create', displayLabel: 'Create Content', icon: 'create' },
  { label: 'Live News', icon: 'news' },
  { label: 'AI Presenter', displayLabel: 'Morah AI Presenter', icon: 'presenter' },
  { label: 'Podcast / Public Discussion', icon: 'podcast' },
  { label: 'Sophia AI Receptionist', icon: 'receptionist' },
  { label: 'Maurice AI Distribution Agent', icon: 'analytics' },
  { label: 'Projects', icon: 'projects' },
  { label: 'Production Approval', icon: 'theatre' },
  { label: 'Media', icon: 'media' },
  { label: 'Studio Theatre', icon: 'theatre' },
  { label: 'Voices', icon: 'voices' },
  { label: 'Brand Kit', icon: 'brand' },
  { label: 'Analytics', icon: 'analytics' },
  { label: 'Usage & Allowance', icon: 'analytics' },
  { label: 'Documents & Signing', icon: 'documents' },
  { label: 'E-filing', icon: 'documents' },
  { label: 'Actors', icon: 'organization' },
  { label: 'Organisation Management', icon: 'organization' },
]

function SidebarIcon({ name }) {
  const paths = {
    dashboard: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="4" rx="1.5" /><rect x="14" y="10" width="7" height="11" rx="1.5" /><rect x="3" y="13" width="7" height="8" rx="1.5" /></>,
    create: <><path d="M12 5v14" /><path d="M5 12h14" /></>,
    news: <><path d="M4 4h16v15H4z" /><path d="M8 8h8M8 12h8M8 16h5" /></>,
    presenter: <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="m10 8 5 2.5-5 2.5z" /><path d="M8 21h8M12 17v4" /></>,
    projects: <><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H10l2 2h7.5A1.5 1.5 0 0 1 21 9.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" /><path d="M3.5 10h17" /></>,
    media: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9" r="1.5" /><path d="m4 17 5-5 3 3 3-4 5 6" /></>,
    voices: <><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" /></>,
    brand: <><path d="m12 3 2.5 5.5L20 11l-5.5 2.5L12 19l-2.5-5.5L4 11l5.5-2.5z" /><path d="m19 15 1.2 2.8L23 19l-2.8 1.2L19 23l-1.2-2.8L15 19l2.8-1.2z" /></>,
    theatre: <><rect x="3" y="4" width="18" height="15" rx="2" /><path d="m10 8 5 3.5-5 3.5z" /><path d="M8 22h8M12 19v3" /></>,
    analytics: <><path d="M4 20V11M10 20V5M16 20v-8M22 20H2" /></>,
    documents: <><path d="M7 3h7l5 5v13H7z" /><path d="M14 3v5h5M10 13h6M10 17h6" /><path d="M4 7v14" /></>,
    organization: <><circle cx="9" cy="8" r="3" /><path d="M3 20v-1a6 6 0 0 1 12 0v1" /><path d="M16 4a3 3 0 0 1 0 6M18 14a5 5 0 0 1 3 5v1" /></>,
    podcast: <><circle cx="12" cy="12" r="3" /><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.5 5.5a9 9 0 0 0 0 13M18.5 5.5a9 9 0 0 1 0 13" /></>,
    receptionist: <><circle cx="12" cy="8" r="4" /><path d="M5 21v-2a7 7 0 0 1 14 0v2M19 8h2a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-2M5 8H3a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h2" /></>,
  }

  return (
    <svg
      className="sidebar-svg-icon"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths[name] || paths.dashboard}
    </svg>
  )
}
const contentTypes = [
  'TEXT',
  'SCRIPT',
  'VIDEO',
  'AUDIO',
  'IMAGE',
  'SOCIAL_POST',
]

const statusFilters = [
  'ALL',
  'DRAFT',
  'IN_REVIEW',
  'APPROVED',
  'PUBLISHED',
  'ARCHIVED',
]

const statusLabels = {
  DRAFT: 'Draft',
  IN_REVIEW: 'In Review',
  APPROVED: 'Approved',
  PUBLISHED: 'Published',
  ARCHIVED: 'Archived',
}

const typeLabels = {
  TEXT: 'Text',
  SCRIPT: 'Script',
  VIDEO: 'Video',
  AUDIO: 'Audio',
  IMAGE: 'Image',
  SOCIAL_POST: 'Social Post',
}

const presenterOptions = [
  {
    id: 'avesta',
    name: 'System Avesta',
    role: 'DiraFlow AI Presenter',
    description:
      'Professional digital presenter designed for business communication, news and executive presentations.',
    category: 'System',
    initials: 'SA',
  },
  {
    id: 'executive',
    name: 'Executive Presenter',
    role: 'Corporate Communications',
    description:
      'A confident executive presentation persona for leadership updates, reports and business announcements.',
    category: 'Business',
    initials: 'EP',
  },
  {
    id: 'news',
    name: 'News Presenter',
    role: 'News & Current Affairs',
    description:
      'Designed for structured news delivery, briefings and information-led presentations.',
    category: 'News',
    initials: 'NP',
  },
  {
    id: 'specialist',
    name: 'Product Specialist',
    role: 'Product & Marketing',
    description:
      'A polished presenter for product demonstrations, customer education and marketing communication.',
    category: 'Marketing',
    initials: 'PS',
  },
]

const voiceOptions = [
  {
    id: 'professional-female',
    name: 'Matilda Professional',
    language: 'English',
    accent: 'International',
    style: 'Professional',
    gender: 'Female',
    elevenLabsVoiceId: 'XrExE9yKIg1WjnnlVkGX',
  },
  {
    id: 'executive-male',
    name: 'Eric Executive',
    language: 'English',
    accent: 'International',
    style: 'Executive',
    gender: 'Male',
    elevenLabsVoiceId: 'cjVigY5qzO86Huf0OWal',
  },
  {
    id: 'news-female',
    name: 'Sarah News',
    language: 'English',
    accent: 'International',
    style: 'News',
    gender: 'Female',
    elevenLabsVoiceId: 'EXAVITQu4vr4xnSDxMaL',
  },
  {
    id: 'africa-male',
    name: 'George Business',
    language: 'English',
    accent: 'International',
    style: 'Warm',
    gender: 'Male',
    elevenLabsVoiceId: 'JBFqnCBsd6RMkjVDRZzb',
  },
]
const presenterStyles = `
.presenter-studio {
  max-width: 1400px;
  margin: 0 auto;
}

.presenter-hero {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 32px;
  margin-bottom: 26px;
}

.presenter-hero-copy {
  max-width: 760px;
}

.presenter-hero h1 {
  margin: 5px 0 10px;
  font-size: 32px;
  line-height: 1.15;
  letter-spacing: -0.8px;
}

.presenter-hero-text {
  margin: 0;
  color: #667085;
  font-size: 15px;
  line-height: 1.7;
}

.presenter-readiness {
  min-width: 210px;
  border: 1px solid #e4e7ec;
  background: #ffffff;
  border-radius: 14px;
  padding: 15px 17px;
  box-shadow: 0 4px 16px rgba(16, 24, 40, 0.04);
}

.presenter-readiness-label {
  display: block;
  color: #98a2b3;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 1px;
  text-transform: uppercase;
  margin-bottom: 7px;
}

.presenter-readiness-value {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 700;
  color: #344054;
}

.presenter-readiness-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #12b76a;
  box-shadow: 0 0 0 4px rgba(18, 183, 106, 0.1);
}

.presenter-stepper {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 0;
  background: #ffffff;
  border: 1px solid #e4e7ec;
  border-radius: 16px;
  padding: 8px;
  margin-bottom: 20px;
  box-shadow: 0 4px 18px rgba(16, 24, 40, 0.04);
}

.presenter-step {
  position: relative;
  display: flex;
  align-items: center;
  gap: 11px;
  border: 0;
  background: transparent;
  padding: 13px 15px;
  border-radius: 11px;
  cursor: pointer;
  text-align: left;
  color: #667085;
}

.presenter-step:hover {
  background: #f8fafc;
}

.presenter-step.active {
  background: #f3f7ff;
  color: #1d4ed8;
}

.presenter-step-number {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  border-radius: 50%;
  border: 1px solid #d0d5dd;
  background: #ffffff;
  color: #667085;
  font-size: 12px;
  font-weight: 800;
}

.presenter-step.active .presenter-step-number {
  border-color: #315efb;
  background: #315efb;
  color: #ffffff;
}

.presenter-step.complete .presenter-step-number {
  border-color: #12b76a;
  background: #12b76a;
  color: #ffffff;
}

.presenter-step-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.presenter-step-copy strong {
  font-size: 13px;
}

.presenter-step-copy span {
  font-size: 11px;
  color: #98a2b3;
}

.presenter-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 310px;
  gap: 20px;
}

.presenter-main-panel,
.presenter-summary-panel {
  border: 1px solid #e4e7ec;
  background: #ffffff;
  border-radius: 16px;
  box-shadow: 0 4px 18px rgba(16, 24, 40, 0.04);
}

.presenter-main-panel {
  min-height: 570px;
  padding: 26px;
}

.presenter-summary-panel {
  padding: 21px;
  align-self: start;
  position: sticky;
  top: 20px;
}

.presenter-panel-heading {
  margin-bottom: 22px;
}

.presenter-panel-heading h2 {
  margin: 0 0 6px;
  font-size: 19px;
  color: #101828;
}

.presenter-panel-heading p {
  margin: 0;
  color: #667085;
  font-size: 13px;
  line-height: 1.6;
}

.presenter-option-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.presenter-option-card {
  position: relative;
  display: flex;
  gap: 15px;
  width: 100%;
  padding: 17px;
  border: 1px solid #e4e7ec;
  border-radius: 14px;
  background: #ffffff;
  text-align: left;
  cursor: pointer;
  transition: 0.18s ease;
}

.presenter-option-card:hover {
  border-color: #b8c6e8;
  box-shadow: 0 7px 20px rgba(16, 24, 40, 0.06);
}

.presenter-option-card.selected {
  border-color: #315efb;
  background: #f7f9ff;
  box-shadow: 0 0 0 2px rgba(49, 94, 251, 0.08);
}

.presenter-avatar {
  width: 62px;
  height: 76px;
  flex: 0 0 62px;
  border-radius: 12px;
  background: linear-gradient(145deg, #172554, #315efb);
  color: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 15px;
  font-weight: 800;
  box-shadow: inset 0 0 0 1px rgba(255,255,255,0.16);
}

.presenter-option-content {
  min-width: 0;
}

.presenter-option-content h3 {
  margin: 0 0 4px;
  font-size: 14px;
  color: #101828;
}

.presenter-option-role {
  display: block;
  margin-bottom: 8px;
  color: #315efb;
  font-size: 11px;
  font-weight: 700;
}

.presenter-option-content p {
  margin: 0;
  color: #667085;
  font-size: 12px;
  line-height: 1.55;
}

.presenter-category {
  display: inline-flex;
  margin-top: 11px;
  padding: 4px 8px;
  border-radius: 999px;
  background: #f2f4f7;
  color: #667085;
  font-size: 10px;
  font-weight: 700;
}

.presenter-selected-check {
  position: absolute;
  top: 13px;
  right: 13px;
  width: 21px;
  height: 21px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: #315efb;
  color: #ffffff;
  font-size: 11px;
  font-weight: 800;
}

.voice-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.voice-card {
  display: flex;
  align-items: center;
  gap: 13px;
  padding: 15px;
  border: 1px solid #e4e7ec;
  border-radius: 13px;
  background: #ffffff;
  cursor: pointer;
  text-align: left;
}

.voice-card:hover {
  border-color: #b8c6e8;
}

.voice-card.selected {
  border-color: #315efb;
  background: #f7f9ff;
}

.voice-selection-indicator {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  flex: 0 0 22px;
  border: 2px solid #98a2b3;
  border-radius: 50%;
  background: #fff;
  color: #fff;
  font-size: 13px;
  font-weight: 700;
  box-sizing: border-box;
}

.voice-card.selected .voice-selection-indicator {
  border-color: #315efb;
  background: #315efb;
}

.voice-copy {
  min-width: 0;
  flex: 1;
}

.voice-copy strong {
  display: block;
  color: #101828;
  font-size: 13px;
  margin-bottom: 4px;
}

.voice-copy span {
  display: block;
  color: #667085;
  font-size: 11px;
  line-height: 1.45;
}

.voice-preview {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  min-height: 34px;
  padding: 0 11px;
  border: 1px solid #d0d5dd;
  border-radius: 8px;
  background: #fff;
  color: #344054;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}

.voice-preview:hover {
  border-color: #315efb;
  background: #f2f5ff;
}

.script-layout {
  display: grid;
  grid-template-columns: 1fr 285px;
  gap: 18px;
}

.script-editor {
  width: 100%;
  min-height: 350px;
  resize: vertical;
  border: 1px solid #d0d5dd;
  border-radius: 12px;
  padding: 17px;
  font: inherit;
  font-size: 14px;
  line-height: 1.7;
  color: #101828;
  outline: none;
  box-sizing: border-box;
}

.script-editor:focus {
  border-color: #315efb;
  box-shadow: 0 0 0 3px rgba(49, 94, 251, 0.08);
}

.script-controls {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.presenter-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.presenter-field label {
  color: #475467;
  font-size: 11px;
  font-weight: 700;
}

.presenter-field select,
.presenter-field input {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid #d0d5dd;
  border-radius: 9px;
  padding: 10px 11px;
  background: #ffffff;
  color: #344054;
  outline: none;
}

.presenter-field select:focus,
.presenter-field input:focus {
  border-color: #315efb;
}

.script-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 9px;
  color: #98a2b3;
  font-size: 11px;
}

.ai-script-button {
  width: 100%;
  border: 1px solid #c7d2fe;
  background: #eef2ff;
  color: #3730a3;
  border-radius: 10px;
  padding: 11px 13px;
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
}

.ai-script-button:hover {
  background: #e0e7ff;
}

.production-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.production-choice-group {
  display: flex;
  gap: 9px;
}

.production-choice {
  flex: 1;
  padding: 14px;
  border: 1px solid #d0d5dd;
  border-radius: 11px;
  background: #ffffff;
  cursor: pointer;
  text-align: left;
}

.production-choice.selected {
  border-color: #315efb;
  background: #f7f9ff;
}

.production-choice strong {
  display: block;
  margin-bottom: 3px;
  font-size: 13px;
  color: #101828;
}

.production-choice span {
  font-size: 10px;
  color: #667085;
}

.production-option {
  padding: 15px;
  border: 1px solid #e4e7ec;
  border-radius: 12px;
}

.production-option-label {
  display: block;
  margin-bottom: 8px;
  color: #475467;
  font-size: 11px;
  font-weight: 700;
}

.production-option select {
  width: 100%;
  border: 1px solid #d0d5dd;
  border-radius: 9px;
  padding: 10px;
  background: #ffffff;
}

.production-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 26px;
  padding-top: 20px;
  border-top: 1px solid #eaecf0;
}

.presenter-nav-actions {
  display: flex;
  gap: 9px;
}

.presenter-summary-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 17px;
}

.presenter-summary-heading h3 {
  margin: 0;
  color: #101828;
  font-size: 14px;
}

.ready-badge {
  padding: 5px 8px;
  border-radius: 999px;
  background: #ecfdf3;
  color: #027a48;
  font-size: 9px;
  font-weight: 800;
  text-transform: uppercase;
}

.summary-preview {
  min-height: 170px;
  border-radius: 13px;
  background: linear-gradient(145deg, #101828, #1d2939);
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 17px;
  overflow: hidden;
}

.summary-presenter {
  width: 82px;
  height: 112px;
  border-radius: 17px;
  background: linear-gradient(145deg, #344054, #315efb);
  display: flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
  font-weight: 800;
  font-size: 19px;
}

.summary-list {
  display: flex;
  flex-direction: column;
  gap: 0;
  margin-bottom: 18px;
}

.summary-row {
  display: flex;
  justify-content: space-between;
  gap: 14px;
  padding: 10px 0;
  border-bottom: 1px solid #f2f4f7;
}

.summary-row span {
  color: #98a2b3;
  font-size: 11px;
}

.summary-row strong {
  color: #344054;
  font-size: 11px;
  text-align: right;
}

.production-ready-box {
  padding: 13px;
  border-radius: 11px;
  background: #f8fafc;
  border: 1px solid #eaecf0;
  margin-bottom: 14px;
}

.production-ready-box strong {
  display: block;
  color: #344054;
  font-size: 11px;
  margin-bottom: 4px;
}

.production-ready-box span {
  color: #667085;
  font-size: 10px;
  line-height: 1.5;
}

.generate-button {
  width: 100%;
  min-height: 45px;
  border: 0;
  border-radius: 10px;
  background: #315efb;
  color: #ffffff;
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
  box-shadow: 0 5px 14px rgba(49, 94, 251, 0.22);
}

.generate-button:hover {
  background: #2449d8;
}

.presenter-footer-note {
  margin-top: 18px;
  color: #98a2b3;
  font-size: 10px;
  line-height: 1.6;
  text-align: center;
}

.presenter-preview {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 270px;
  gap: 20px;
}

.preview-stage {
  min-height: 470px;
  border-radius: 16px;
  background: #101828;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
  overflow: hidden;
}

.preview-stage::before {
  content: '';
  position: absolute;
  inset: 0;
  background:
    radial-gradient(circle at 50% 35%, rgba(49, 94, 251, 0.25), transparent 35%),
    linear-gradient(180deg, rgba(255,255,255,0.02), rgba(0,0,0,0.2));
}

.preview-presenter {
  position: relative;
  z-index: 1;
  width: 170px;
  height: 265px;
  border-radius: 30px 30px 22px 22px;
  background: linear-gradient(145deg, #344054, #315efb);
  display: flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
  font-size: 30px;
  font-weight: 800;
  box-shadow: 0 25px 70px rgba(0,0,0,0.3);
}

.preview-overlay {
  position: absolute;
  z-index: 2;
  left: 20px;
  right: 20px;
  bottom: 20px;
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
}

.preview-title {
  color: #ffffff;
}

.preview-title strong {
  display: block;
  font-size: 13px;
  margin-bottom: 4px;
}

.preview-title span {
  font-size: 10px;
  color: #cbd5e1;
}

.preview-format {
  padding: 6px 9px;
  border-radius: 7px;
  background: rgba(255,255,255,0.1);
  color: #ffffff;
  font-size: 9px;
  font-weight: 800;
}

.preview-checklist {
  border: 1px solid #e4e7ec;
  border-radius: 14px;
  padding: 17px;
  background: #ffffff;
}

.preview-checklist h3 {
  margin: 0 0 15px;
  font-size: 13px;
  color: #101828;
}

.preview-check {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  margin-bottom: 13px;
}

.preview-check-mark {
  width: 18px;
  height: 18px;
  flex: 0 0 18px;
  border-radius: 50%;
  background: #ecfdf3;
  color: #039855;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 9px;
  font-weight: 800;
}

.preview-check strong {
  display: block;
  color: #344054;
  font-size: 11px;
}

.preview-check span {
  display: block;
  margin-top: 2px;
  color: #98a2b3;
  font-size: 9px;
}

@media (max-width: 1100px) {
  .presenter-workspace,
  .script-layout,
  .presenter-preview {
    grid-template-columns: 1fr;
  }

  .presenter-summary-panel {
    position: static;
  }
}

@media (max-width: 760px) {
  .presenter-hero,
  .production-actions {
    flex-direction: column;
  }

  .presenter-stepper,
  .presenter-option-grid,
  .voice-grid,
  .production-grid {
    grid-template-columns: 1fr;
  }

  .presenter-main-panel {
    padding: 18px;
  }
}
`

function getStoredToken() {
  return (
    localStorage.getItem('token') ||
    localStorage.getItem('accessToken') ||
    localStorage.getItem('diraflow_token') ||
    ''
  )
}
async function apiRequest(path, options = {}) {
  const token = getStoredToken()
  const organizationId = localStorage.getItem('organizationId') || ''
  const workspaceId = localStorage.getItem('workspaceId') || ''

  const headers = {
    'Content-Type': 'application/json',
    ...(organizationId ? { 'x-organization-id': organizationId } : {}),
    ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}),
    ...(options.headers || {}),
  }

  if (token) {
    headers.Authorization = `Bearer ${token}`
  }

  const isFormData = options.body instanceof FormData
  const isPlainObject =
    options.body !== null &&
    typeof options.body === 'object' &&
    (Array.isArray(options.body) ||
      Object.getPrototypeOf(options.body) === Object.prototype)

  const requestBody = isPlainObject
    ? JSON.stringify(options.body)
    : options.body

  if (isFormData) {
    delete headers['Content-Type']
    delete headers['content-type']
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    body: requestBody,
    headers,
  })

  let payload = null

  try {
    payload = await response.json()
  } catch {
    payload = null
  }

  if (!response.ok) {
    const apiError = new Error(payload?.error || payload?.message || ('Request failed with status ' + response.status))
    apiError.status = response.status
    throw apiError
  }

  return payload
}

function MediaAssetPreview({ asset }) {
  const [source, setSource] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    let objectUrl = ''

    async function loadPreview() {
      try {
        const payload = await apiRequest(
          `/api/assets/${encodeURIComponent(asset.id)}/download-url`
        )
        let url = payload?.downloadUrl || ''
        if (payload?.localFile && payload?.fileUrl) {
          const token = getStoredToken()
          const organizationId = localStorage.getItem('organizationId') || ''
          const workspaceId = localStorage.getItem('workspaceId') || ''
          const response = await fetch(`${API_BASE_URL}${payload.fileUrl}`, {
            headers: {
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
              ...(organizationId ? { 'x-organization-id': organizationId } : {}),
              ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}),
            },
          })
          if (!response.ok) {
            throw new Error(`Preview file retrieval failed (${response.status}).`)
          }
          objectUrl = URL.createObjectURL(await response.blob())
          url = objectUrl
        }
        if (!url) throw new Error('The server did not provide a preview file.')
        if (active) {
          setSource(url)
        } else if (objectUrl) {
          URL.revokeObjectURL(objectUrl)
        }
      } catch (previewError) {
        if (active) setError(previewError.message || 'Preview is unavailable.')
      }
    }

    loadPreview()
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [asset.id])

  if (error) return <small role="alert">{error}</small>
  if (!source) return <small role="status">Loading preview...</small>
  if (asset.mimeType?.startsWith('audio/')) {
    return <audio controls preload="metadata" src={source} aria-label={`Preview ${asset.originalFilename}`} />
  }
  if (asset.mimeType?.startsWith('video/')) {
    return <video controls preload="metadata" src={source} aria-label={`Preview ${asset.originalFilename}`} style={{ width: 'min(100%, 360px)', maxHeight: 220 }} />
  }
  if (asset.mimeType?.startsWith('image/')) {
    return <img src={source} alt={asset.originalFilename} style={{ maxWidth: 180, maxHeight: 120, objectFit: 'cover' }} />
  }
  return null
}

function formatDate(value) {
  if (!value) {
    return 'N/A';
  }

  const date = new Date(value)

  if (Number.isNaN(date.getTime())) {
    return 'N/A';
  }

  return date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
}

function formatType(type) {
  return typeLabels[type] || type || 'Unknown'
}

function StatusBadge({ status }) {
  return (
    <span className={`content-status status-${status?.toLowerCase()}`}>
      <span className="status-badge-dot" />
      {statusLabels[status] || status}
    </span>
  )
}

function TypeBadge({ type }) {
  return (
    <span className={`content-type type-${type?.toLowerCase()}`}>
      {formatType(type)}
    </span>
  )
}

function getYouTubeVideoId(value) {
  try {
    const parsed = new URL(value.trim())
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '')
    let videoId = ''

    if (hostname === 'youtu.be') {
      videoId = parsed.pathname.split('/').filter(Boolean)[0] || ''
    } else if (
      ['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com'].includes(hostname)
    ) {
      if (parsed.pathname === '/watch') {
        videoId = parsed.searchParams.get('v') || ''
      } else {
        const match = parsed.pathname.match(/^\/(?:embed|shorts|live)\/([^/?]+)/)
        videoId = match?.[1] || ''
      }
    }

    return /^[A-Za-z0-9_-]{11}$/.test(videoId) ? videoId : null
  } catch {
    return null
  }
}

function getScopedRolePermissions(user, organizationId, workspaceId) {
  if (
    !organizationId ||
    !workspaceId ||
    !Array.isArray(user?.roleAssignments)
  ) {
    return []
  }

  const assignments = user.roleAssignments.filter(assignment =>
    (
      assignment.organizationId === organizationId &&
      (
        assignment.workspaceId == null ||
        assignment.workspaceId === workspaceId
      )
    ) ||
    (
      assignment.organizationId == null &&
      assignment.workspaceId === workspaceId
    )
  )

  return [
    ...new Set(
      assignments.flatMap(assignment =>
        Array.isArray(assignment.permissions)
          ? assignment.permissions
          : []
      )
    ),
  ]
}
function App() {
  const [activePage, setActivePage] = useState('Dashboard')
  const [signingDraftTitle, setSigningDraftTitle] = useState('')
  const [signingDraftDescription, setSigningDraftDescription] = useState('')
  const [signingDraftFile, setSigningDraftFile] = useState(null)
  const [signingParticipantsText, setSigningParticipantsText] = useState('')
  const [signingDraftSubmitting, setSigningDraftSubmitting] = useState(false)
  const [signingDraftError, setSigningDraftError] = useState('')
  const [signingDraftEnvelope, setSigningDraftEnvelope] = useState(null)
  const [signingDraftPreviewStatus, setSigningDraftPreviewStatus] = useState('')
  const signingDraftPreviewRequestRef = useRef(0)

  async function handleSigningDraftFileChange(event) {
    const file = event.target.files?.[0] || null
    const requestId = ++signingDraftPreviewRequestRef.current

    setSigningDraftFile(file)
    setSigningDraftError('')
    setSigningDraftDescription('')

    if (!file) {
      setSigningDraftPreviewStatus('')
      return
    }

    const title = file.name
      .replace(/\.pdf$/i, '')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()

    setSigningDraftTitle(title.slice(0, 160))

    if (
      file.type !== 'application/pdf' &&
      !file.name.toLowerCase().endsWith('.pdf')
    ) {
      setSigningDraftPreviewStatus('Choose a PDF document to preview.')
      return
    }

    if (file.size <= 0 || file.size > 25 * 1024 * 1024) {
      setSigningDraftPreviewStatus('The PDF must be greater than 0 bytes and no larger than 25 MB.')
      return
    }

    setSigningDraftPreviewStatus('Extracting document text…')

    try {
      const formData = new FormData()
      formData.append('file', file)

      const payload = await apiRequest('/api/signing/envelopes/preview', {
        method: 'POST',
        body: formData,
      })

      if (requestId !== signingDraftPreviewRequestRef.current) return

      setSigningDraftDescription(payload?.description || '')
      setSigningDraftPreviewStatus(
        payload?.extractionAvailable
          ? 'Description populated from PDF text. You can edit it.'
          : 'No selectable PDF text found. Enter a description manually if needed.'
      )
    } catch {
      if (requestId !== signingDraftPreviewRequestRef.current) return

      setSigningDraftPreviewStatus(
        'Text preview unavailable. You can enter a description manually.'
      )
    }
  }
  const [signingEnvelopes, setSigningEnvelopes] = useState([])
  const [signingEnvelopesLoading, setSigningEnvelopesLoading] = useState(false)
  const [signingEnvelopesError, setSigningEnvelopesError] = useState('')
  const [signingDistributionBusyId, setSigningDistributionBusyId] = useState('')
  const [signingDistributionNotice, setSigningDistributionNotice] = useState('')
  const [signingFilingBusyId, setSigningFilingBusyId] = useState('')
  const [signingEvidenceDownloadBusyId, setSigningEvidenceDownloadBusyId] = useState('')
  const [signingFilingNotice, setSigningFilingNotice] = useState('')
  const [signingFilingForms, setSigningFilingForms] = useState({})
  const [signingAccessMembers, setSigningAccessMembers] = useState([])
  const [signingAccessLoading, setSigningAccessLoading] = useState(false)
  const [signingAccessError, setSigningAccessError] = useState('')
  const [signingAccessNotice, setSigningAccessNotice] = useState('')
  const [signingAccessBusyUserId, setSigningAccessBusyUserId] = useState('')
  const [signingAccessManageAvailable, setSigningAccessManageAvailable] = useState(false)



  const [apiStatus, setApiStatus] = useState('checking')
  const [voiceUsage, setVoiceUsage] = useState(null)
  const [voiceUsageLoading, setVoiceUsageLoading] = useState(false)
  const [voiceUsageError, setVoiceUsageError] = useState('')
  const [creditLedger, setCreditLedger] = useState(null)
  const [creditLedgerLoading, setCreditLedgerLoading] = useState(false)
  const [creditLedgerError, setCreditLedgerError] = useState('')

  const [currentUser, setCurrentUser] = useState(null)
  const [platformOverview, setPlatformOverview] = useState(null)
  const [platformOverviewLoading, setPlatformOverviewLoading] = useState(false)
  const [platformOverviewError, setPlatformOverviewError] = useState('')

  const userPermissions = Array.isArray(currentUser?.permissions)
    ? currentUser.permissions
    : []
  const [selectedOrganizationId, setSelectedOrganizationId] = useState(
    () => localStorage.getItem('organizationId') || ''
  )
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState(
    () => localStorage.getItem('workspaceId') || ''
  )

  const scopedContentPermissions = getScopedRolePermissions(
    currentUser,
    selectedOrganizationId,
    selectedWorkspaceId
  )

  const canManageSelectedOrganization =
    Array.isArray(currentUser?.roleAssignments) &&
    currentUser.roleAssignments.some(assignment =>
      assignment.organizationId === selectedOrganizationId &&
      assignment.roleName === 'Organization Admin' &&
      assignment.isOrganizationAdmin === true
    )

  const canManageOrganizationEmail =
    canManageSelectedOrganization &&
    Array.isArray(currentUser?.permissions) &&
    currentUser.permissions.includes('signing.email.manage')
  const [isWorkspaceContextOpen, setIsWorkspaceContextOpen] = useState(false)

  const [organizationInvitationRoles, setOrganizationInvitationRoles] = useState([])
  const [organizationInvitations, setOrganizationInvitations] = useState([])
  const [organizationInvitationsLoading, setOrganizationInvitationsLoading] = useState(false)
  const [organizationInvitationsError, setOrganizationInvitationsError] = useState('')
  const [organizationInvitationsSuccess, setOrganizationInvitationsSuccess] = useState('')
  const [organizationInvitationEmail, setOrganizationInvitationEmail] = useState('')
  const [organizationInvitationRoleId, setOrganizationInvitationRoleId] = useState('')
  const [organizationInvitationWorkspaceId, setOrganizationInvitationWorkspaceId] = useState('')
  const [organizationInvitationSubmitting, setOrganizationInvitationSubmitting] = useState(false)
  const [organizationInvitationRevokingId, setOrganizationInvitationRevokingId] = useState('')

  const [organizationEmailAccounts, setOrganizationEmailAccounts] = useState([])
  const [organizationEmailLoading, setOrganizationEmailLoading] = useState(false)
  const [organizationEmailSaving, setOrganizationEmailSaving] = useState(false)
  const [organizationEmailVerifyingId, setOrganizationEmailVerifyingId] = useState('')
  const [organizationEmailError, setOrganizationEmailError] = useState('')
  const [organizationEmailSuccess, setOrganizationEmailSuccess] = useState('')
  const [organizationEmailProvider, setOrganizationEmailProvider] = useState('GMAIL')
  const [organizationEmailSenderName, setOrganizationEmailSenderName] = useState('')
  const [organizationEmailSenderAddress, setOrganizationEmailSenderAddress] = useState('')
  const [organizationEmailUsername, setOrganizationEmailUsername] = useState('')
  const [organizationEmailPassword, setOrganizationEmailPassword] = useState('')
  const [organizationEmailDefault, setOrganizationEmailDefault] = useState(true)

  const canCreateContent =
    Array.isArray(currentUser?.permissions) &&
    currentUser.permissions.includes('content.create')
  const [authLoading, setAuthLoading] = useState(true)
  const [showLanding, setShowLanding] = useState(() =>
    !['/accept-invitation', '/reset-password'].includes(
      window.location.pathname.replace(/\/+$/, '')
    )
  )
  const [authError, setAuthError] = useState('')
  const [authMode, setAuthMode] = useState(() =>
    window.location.pathname.replace(/\/+$/, '') === '/reset-password'
      ? 'reset-confirm'
      : 'login'
  )
  const [authNotice, setAuthNotice] = useState('')
  const [resetToken, setResetToken] = useState(() =>
    window.location.pathname.replace(/\/+$/, '') === '/reset-password'
      ? new URLSearchParams(window.location.search).get('token') || ''
      : ''
  )
  const [resetPassword, setResetPassword] = useState('')
  const [resetPasswordConfirm, setResetPasswordConfirm] = useState('')
  const [resetSubmitting, setResetSubmitting] = useState(false)
  const [registrationSubmitting, setRegistrationSubmitting] = useState(false)
  const [signupForm, setSignupForm] = useState({
    firstName: '',
    lastName: '',
    email: '',
    password: '',
    confirmPassword: '',
  })

  const [loginForm, setLoginForm] = useState({
    email: '',
    password: '',
  })

  const [loginSubmitting, setLoginSubmitting] = useState(false)
  const [invitationToken, setInvitationToken] = useState(() => {
    if (window.location.pathname.replace(/\/+$/, '') !== '/accept-invitation') return ''
    return new URLSearchParams(window.location.search).get('token') || ''
  })
  const [invitationStatus, setInvitationStatus] = useState('')

  const [content, setContent] = useState([])
  const [distributionMode, setDistributionMode] = useState('SCHEDULE')
  const [distributionContentId, setDistributionContentId] = useState('')
  const [distributionDate, setDistributionDate] = useState('')
  const [distributionTime, setDistributionTime] = useState('09:00')
  const [distributionTimezone, setDistributionTimezone] = useState('Africa/Lagos')
  const [distributionRepeatInterval, setDistributionRepeatInterval] = useState('WEEK')
  const [distributionRepeatCount, setDistributionRepeatCount] = useState('1')
  const [distributionPlatforms, setDistributionPlatforms] = useState([])
  const [distributionFeedback, setDistributionFeedback] = useState('')
  const [distributionError, setDistributionError] = useState('')
  const [distributionPlans, setDistributionPlans] = useState([])
  const [distributionPlansLoading, setDistributionPlansLoading] = useState(false)
  const [distributionPlansError, setDistributionPlansError] = useState('')
  const [distributionSubmitting, setDistributionSubmitting] = useState(false)
  const [distributionCancellingId, setDistributionCancellingId] = useState('')
  const [contentLoading, setContentLoading] = useState(false)
  const [contentError, setContentError] = useState('')
  const [mediaAssets, setMediaAssets] = useState([])
  const mediaAssetsRef = useRef([])
  const [mediaLoading, setMediaLoading] = useState(false)
  const [mediaHasMore, setMediaHasMore] = useState(false)
  const [approvedCommercialAssets, setApprovedCommercialAssets] = useState([])
  const [commercialLibrarySearch, setCommercialLibrarySearch] = useState('')
  const [commercialLibraryHasMore, setCommercialLibraryHasMore] = useState(false)
  const [commercialLibraryNextOffset, setCommercialLibraryNextOffset] = useState(null)
  const [commercialLibraryLoading, setCommercialLibraryLoading] = useState(false)
  const [commercialLibraryError, setCommercialLibraryError] = useState('')
  const [commercialPickerOpen, setCommercialPickerOpen] = useState(false)
  const commercialLibraryRequestRef = useRef(0)
  const [commercialAssetIds, setCommercialAssetIds] = useState([])
  const [selectedCommercialAssets, setSelectedCommercialAssets] = useState([])
  const [commercialAssetsLoading, setCommercialAssetsLoading] = useState(false)
  const [commercialAssetsError, setCommercialAssetsError] = useState('')
  const commercialAssetsRequestRef = useRef(0)
  const commercialAssetIdsRef = useRef(commercialAssetIds)
  const [mediaUploading, setMediaUploading] = useState(false)
  const [mediaError, setMediaError] = useState('')
  const [mediaFeedback, setMediaFeedback] = useState('')
  const [mediaPreview, setMediaPreview] = useState(null)
  const [mediaRestoreAttempted, setMediaRestoreAttempted] = useState(false)
  const [externalVideoUrl, setExternalVideoUrl] = useState('')
  const [studioPreferences, setStudioPreferences] = useState([])
  const [liveNews, setLiveNews] = useState(null)
  const [liveNewsLoading, setLiveNewsLoading] = useState(false)
  const [liveNewsError, setLiveNewsError] = useState('')
  const [liveNewsIngestingSources, setLiveNewsIngestingSources] = useState({})
  const [liveNewsIngestionResults, setLiveNewsIngestionResults] = useState({})
  const [liveNewsSourceErrors, setLiveNewsSourceErrors] = useState({})
  const [liveNewsEditionAction, setLiveNewsEditionAction] = useState({})
  const [liveNewsSourceForm, setLiveNewsSourceForm] = useState({
    name: '',
    sourceUrl: '',
    feedUrl: '',
    sourceType: 'INTERNATIONAL',
  })

  // Live News commercial campaign state - separate from Macus production.
  const [liveNewsCampaigns, setLiveNewsCampaigns] = useState([])
  const [liveNewsCampaignsLoading, setLiveNewsCampaignsLoading] = useState(false)
  const [liveNewsCampaignsError, setLiveNewsCampaignsError] = useState('')
  const [liveNewsCampaignsFeedback, setLiveNewsCampaignsFeedback] = useState('')
  const [liveNewsCampaignAssets, setLiveNewsCampaignAssets] = useState([])
  const [liveNewsCampaignAssetsLoading, setLiveNewsCampaignAssetsLoading] = useState(false)
  const [liveNewsCampaignAssetsError, setLiveNewsCampaignAssetsError] = useState('')
  const [liveNewsCampaignSubmitting, setLiveNewsCampaignSubmitting] = useState(false)
  const [liveNewsCampaignAction, setLiveNewsCampaignAction] = useState({})
  const [liveNewsCampaignReasons, setLiveNewsCampaignReasons] = useState({})
  const [liveNewsCampaignForm, setLiveNewsCampaignForm] = useState({
    advertiserName: '',
    name: '',
    creativeAssetId: '',
    advertiserType: 'BUSINESS',
    advertisingPurpose: '',
    advertDescription: '',
    startsAt: '',
    endsAt: '',
  })
  useEffect(() => {
    if (!mediaPreview?.objectUrl) return undefined
    const objectUrl = mediaPreview.url
    return () => URL.revokeObjectURL(objectUrl)
  }, [mediaPreview?.url, mediaPreview?.objectUrl])

  const [searchTerm, setSearchTerm] = useState('')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [typeFilter, setTypeFilter] = useState('ALL')

  const [selectedContent, setSelectedContent] = useState(null)
  const [productionStatusRecord, setProductionStatusRecord] = useState(null)
  const [productionStatusLoadedForContentId, setProductionStatusLoadedForContentId] = useState(null)
  const [productionSubmittingContentId, setProductionSubmittingContentId] = useState(null)
  const [createDraftId, setCreateDraftId] = useState('')
  const [createProductionContentId, setCreateProductionContentId] = useState('')
  const [productionJobDetailRecord, setProductionJobDetailRecord] = useState(null)
  const [productionJobDetailErrorRecord, setProductionJobDetailErrorRecord] = useState(null)
  const [visualAssetUploading, setVisualAssetUploading] = useState(false)
  const [createVisualAssetIds, setCreateVisualAssetIds] = useState([])
  const [createRecordedVoiceAssetId, setCreateRecordedVoiceAssetId] = useState('')
  const [recordedVoiceInspection, setRecordedVoiceInspection] = useState(null)
  const [recordedVoiceInspectionLoading, setRecordedVoiceInspectionLoading] = useState(false)
  const [advertisementApprovalContentId, setAdvertisementApprovalContentId] = useState('')
  const [approvedVideoContentSearch, setApprovedVideoContentSearch] = useState('')
  const [videoAssociationSearch, setVideoAssociationSearch] = useState('')
  const [videoAssociationCandidates, setVideoAssociationCandidates] = useState([])
  const [videoAssociationCandidate, setVideoAssociationCandidate] = useState(null)
  const [videoAssociationLoading, setVideoAssociationLoading] = useState(false)
  const [videoAssociationError, setVideoAssociationError] = useState('')
  const videoAssociationRequestRef = useRef(0)
  const advertisementUploadInputRef = useRef(null)
  const [productionResolution, setProductionResolution] = useState('1080p')
  const productionSubmissionRef = useRef(null)
  const productionStatusContentId =
    selectedContent?.id ||
    (activePage === 'Create' ? createDraftId || createProductionContentId : null)
  const productionStatus = productionStatusContentId &&
    productionStatusRecord?.contentId === productionStatusContentId
    ? productionStatusRecord.value
    : null
  const productionJobDetail = getProductionJobDetail(
    productionJobDetailRecord,
    productionStatus?.job?.id
  )
  const productionJobDetailError =
    productionJobDetailErrorRecord?.jobId &&
    productionStatus?.job?.id &&
    productionJobDetailErrorRecord.jobId === productionStatus.job.id
      ? productionJobDetailErrorRecord.message || ''
      : ''
  const productionStatusLoading = Boolean(
    currentUser &&
    productionStatusContentId &&
    productionStatusLoadedForContentId !== productionStatusContentId
  )

  function setProductionStatus(value, contentId = selectedContent?.id) {
    setProductionStatusRecord((current) => {
      const previous = current?.contentId === contentId ? current.value : null
      return {
        contentId,
        value: typeof value === 'function' ? value(previous) : value,
      }
    })
  }

  const [form, setForm] = useState({
    title: '',
    description: '',
    type: 'SCRIPT',
    body: '',
  })

  const [formSaving, setFormSaving] = useState(false)
  const [formMessage, setFormMessage] = useState('')
  const [formError, setFormError] = useState('')

  const [presenterStage, setPresenterStage] = useState(1)
  const [selectedPresenter, setSelectedPresenter] = useState(
    presenterOptions[0]
  )
  const [selectedVoice, setSelectedVoice] = useState(
    voiceOptions[0]
  )

  const [murivoLanguage, setMurivoLanguage] = useState('english')
  const [englishVariant, setEnglishVariant] = useState('UK')
  const [murivoSpeaker, setMurivoSpeaker] = useState(24)
  const [murivoSpeed, setMurivoSpeed] = useState(1.0)

  const [script, setScript] = useState(
    'Welcome to DiraFlow MediaAI. Today, I want to share how intelligent digital communication can help businesses transform ideas, information and expertise into professional media experiences.'
  )
const [scriptUploadStage, setScriptUploadStage] = useState(-1)
  const [scriptUploadLoading, setScriptUploadLoading] = useState(false)
  const [processingMediaAssetId, setProcessingMediaAssetId] = useState(null)
  const [scriptUploadError, setScriptUploadError] = useState('')
  const [scriptUploadMessage, setScriptUploadMessage] = useState('')
  const [selectedScriptDocumentFile, setSelectedScriptDocumentFile] = useState(null)
  const [scriptDocumentUploaded, setScriptDocumentUploaded] = useState(false)
  const [scriptDocumentTitle, setScriptDocumentTitle] = useState('')
  const [scriptDocumentDescription, setScriptDocumentDescription] = useState('')
  const [scriptUploadProgress, setScriptUploadProgress] = useState(null)
  const [pendingExtractedScript, setPendingExtractedScript] = useState(null)
  const [scriptLibraryItemId, setScriptLibraryItemId] = useState(null)
  const [scriptExtractedVersionId, setScriptExtractedVersionId] = useState(null)
  const [videoProjects, setVideoProjects] = useState([])
  const [selectedVideoProjectId, setSelectedVideoProjectId] = useState('')
  const documentOperationRef = useRef({
    id: 0,
    active: false,
    controller: null,
  })
  const activePageRef = useRef(activePage)
  const formRevisionRef = useRef(0)

  function beginDocumentOperation() {
    if (documentOperationRef.current.active) return null

    const id = documentOperationRef.current.id + 1
    const controller = new AbortController()
    documentOperationRef.current = { id, active: true, controller }
    return { id, signal: controller.signal }
  }

  function isCurrentDocumentOperation(id) {
    return documentOperationRef.current.active &&
      documentOperationRef.current.id === id
  }

  function finishDocumentOperation(id) {
    if (!isCurrentDocumentOperation(id)) return
    documentOperationRef.current = {
      id,
      active: false,
      controller: null,
    }
  }

  function invalidateDocumentOperation() {
    const current = documentOperationRef.current
    current.controller?.abort()
    documentOperationRef.current = {
      id: current.id + 1,
      active: false,
      controller: null,
    }
  }

  function updateCreateFormFromUser(update) {
    formRevisionRef.current += 1
    setForm(update)
  }

  function showDocumentJobProgress(job, id) {
    if (!isCurrentDocumentOperation(id)) return

    if (job.progress?.format === 'PDF') {
      const progress = job.progress
      setScriptUploadProgress(progress)
      setScriptUploadMessage(
        `Extracting PDF: ${progress.completedPages} of ${progress.totalPages} pages (${progress.completedBatches} of ${Math.ceil(progress.totalPages / progress.batchSize)} batches, ${progress.percent}%).`
      )
    } else {
      setScriptUploadProgress(null)
      setScriptUploadMessage(
        job.status === 'QUEUED'
          ? 'Waiting for document extraction worker...'
          : 'Extracting document...'
      )
    }
  }

  useEffect(() => () => {
    invalidateDocumentOperation()
  }, [])

  useEffect(() => {
    activePageRef.current = activePage
  }, [activePage])

  const loadMediaAssets = useCallback(async ({ preserveError = false, append = false } = {}) => {
    setMediaLoading(true)
    if (!preserveError) setMediaError('')

    try {
      const offset = append ? mediaAssetsRef.current.length : 0
      const payload = await apiRequest(`/api/assets/?limit=100&offset=${offset}`)
      const assets = Array.isArray(payload?.assets) ? payload.assets : []
      if (!append) {
        mediaAssetsRef.current = assets
        setMediaAssets(assets)
      } else {
        setMediaAssets((current) => {
        const seen = new Set(current.map((asset) => asset.id))
          const next = [...current, ...assets.filter((asset) => !seen.has(asset.id))]
          mediaAssetsRef.current = next
          return next
        })
      }
      setMediaHasMore(payload?.hasMore === true)
      return assets
    } catch (error) {
      setMediaError(error.message || 'Unable to load the media library.')
    } finally {
      setMediaLoading(false)
    }
  }, [])

  const handleCommercialAssetSelectionChange = useCallback(async (assetIds) => {
    const requestId = commercialAssetsRequestRef.current + 1
    commercialAssetsRequestRef.current = requestId
    commercialAssetIdsRef.current = assetIds
    setCommercialAssetIds(assetIds)
    setSelectedCommercialAssets([])
    setCommercialAssetsError('')

    if (assetIds.length === 0) {
      setCommercialAssetsLoading(false)
      return
    }

    setCommercialAssetsLoading(true)
    try {
      const payload = await apiRequest('/api/video/commercial-assets/inspect', {
        method: 'POST',
        body: JSON.stringify({ assetIds }),
      })
      if (commercialAssetsRequestRef.current !== requestId) return

      const inspected = Array.isArray(payload?.assets) ? payload.assets : []
      if (inspected.length !== assetIds.length) {
        throw new Error('The selected advertisement files could not all be verified.')
      }

      setSelectedCommercialAssets(inspected)
    } catch (error) {
      if (commercialAssetsRequestRef.current !== requestId) return
      setCommercialAssetsError(
        error.message || 'The selected advertisement videos could not be verified.'
      )
    } finally {
      if (commercialAssetsRequestRef.current === requestId) {
        setCommercialAssetsLoading(false)
      }
    }
  }, [])

  const loadApprovedCommercialAssets = useCallback(async ({
    search = '',
    offset = 0,
    append = false,
  } = {}) => {
    const requestId = commercialLibraryRequestRef.current + 1
    commercialLibraryRequestRef.current = requestId
    setCommercialLibraryLoading(true)
    setCommercialLibraryError('')
    if (!append) setApprovedCommercialAssets([])
    try {
      const query = new URLSearchParams({
        limit: '20',
        offset: String(offset),
      })
      if (search.trim()) query.set('search', search.trim())
      const payload = await apiRequest(
        `/api/video/commercial-assets?${query.toString()}`
      )
      const assets = Array.isArray(payload?.assets) ? payload.assets : []
      if (commercialLibraryRequestRef.current !== requestId) return
      setApprovedCommercialAssets((current) => {
        if (!append) return assets
        const existingIds = new Set(current.map((asset) => asset.id))
        return [
          ...current,
          ...assets.filter((asset) => !existingIds.has(asset.id)),
        ]
      })
      setCommercialLibraryHasMore(payload?.hasMore === true)
      setCommercialLibraryNextOffset(payload?.nextOffset ?? null)
    } catch (error) {
      if (commercialLibraryRequestRef.current !== requestId) return
      setApprovedCommercialAssets([])
      setCommercialLibraryError(
        error.message || 'Unable to load approved advertisement videos.'
      )
    } finally {
      if (commercialLibraryRequestRef.current === requestId) {
        setCommercialLibraryLoading(false)
      }
    }
  }, [])

  const loadVideoAssociationCandidates = async (search) => {
    const normalizedSearch = search.trim()
    if (!normalizedSearch) {
      setVideoAssociationCandidates([])
      setVideoAssociationError('')
      return
    }

    const requestId = videoAssociationRequestRef.current + 1
    videoAssociationRequestRef.current = requestId
    setVideoAssociationLoading(true)
    setVideoAssociationError('')
    try {
      const query = new URLSearchParams({
        limit: '8',
        offset: '0',
        search: normalizedSearch,
        videoOnly: 'true',
        eligibleForAdvertisement: 'true',
      })
      const payload = await apiRequest(`/api/assets/?${query.toString()}`)
      if (videoAssociationRequestRef.current !== requestId) return
      setVideoAssociationCandidates(
        Array.isArray(payload?.assets) ? payload.assets : []
      )
    } catch (error) {
      if (videoAssociationRequestRef.current !== requestId) return
      setVideoAssociationCandidates([])
      setVideoAssociationError(
        error.message || 'Unable to search eligible video assets.'
      )
    } finally {
      if (videoAssociationRequestRef.current === requestId) {
        setVideoAssociationLoading(false)
      }
    }
  }

  const handleCommercialLibrarySearch = async (event) => {
    event.preventDefault()
    await loadApprovedCommercialAssets({
      search: commercialLibrarySearch,
    })
  }

  async function handleMediaUpload(event) {
    const file = selectedScriptDocumentFile
    if (!file) return

    setMediaError('')
    setMediaFeedback('')

    const allowedTypes = new Set([
      'image/jpeg', 'image/png', 'image/webp', 'image/gif',
      'video/mp4', 'video/webm',
      'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg',
      'application/pdf', 'text/plain',
    ])

    if (!allowedTypes.has(file.type)) {
      setMediaError('This file type is not supported. Choose an accepted image, audio, video, PDF or plain-text file.')
      event.target.value = ''
      return
    }

    if (file.size < 1 || file.size > 100 * 1024 * 1024) {
      setMediaError('Choose a non-empty file no larger than 100 MB.')
      event.target.value = ''
      return
    }

    setMediaUploading(true)
    setMediaFeedback('Requesting an upload request...')

    try {
      const request = await apiRequest('/api/assets/upload-url', {
        method: 'POST',
        body: JSON.stringify({
          originalFilename: file.name,
          mimeType: file.type,
          sizeBytes: file.size,
        }),
      })

      if (!request?.success || !request?.asset?.id) {
        throw new Error('The server did not return a valid upload request.')
      }

      if (request.uploadMode === 'local') {
        setMediaFeedback('Uploading file to local development storage...')
        const formData = new FormData()
        formData.append('file', file)

        const token = getStoredToken()
  const organizationId = localStorage.getItem('organizationId') || ''
  const workspaceId = localStorage.getItem('workspaceId') || ''
        const headers = {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(organizationId ? { 'x-organization-id': organizationId } : {}),
          ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}),
        }
        const response = await fetch(
          `${API_BASE_URL}/api/assets/${encodeURIComponent(request.asset.id)}/local-upload`,
          { method: 'POST', headers, body: formData }
        )

        let payload = null
        try {
          payload = await response.json()
        } catch {
          payload = null
        }

        if (!response.ok || !payload?.success) {
          throw new Error(payload?.error ||
        payload?.message || `Local upload failed (${response.status}).`)
        }
      } else {
        if (!request.uploadUrl) {
          throw new Error('The server did not return a storage upload URL.')
        }

        setMediaFeedback('Uploading file to cloud storage...')
        const response = await fetch(request.uploadUrl, {
          method: 'PUT',
          headers: request.requiredHeaders || { 'Content-Type': file.type },
          body: file,
        })

        if (!response.ok) {
          throw new Error(`Storage upload failed (${response.status}). Refresh the library and check the asset status before retrying.`)
        }

        setMediaFeedback('Verifying the stored file...')
        const completion = await apiRequest(
          `/api/assets/${encodeURIComponent(request.asset.id)}/complete`,
          { method: 'POST' }
        )

        if (!completion?.success) {
          throw new Error('The file was uploaded but the server could not verify it.')
        }
      }

      setMediaFeedback(`Uploaded and verified: ${file.name}`)
      await loadMediaAssets()
    } catch (error) {
      setMediaError(error.message || 'The upload could not be completed.')
      setMediaFeedback('')
      await loadMediaAssets({ preserveError: true })
    } finally {
      setMediaUploading(false)
      event.target.value = ''
    }
  }

  async function handleExternalVideoSubmit(event) {
    event.preventDefault()
    setMediaError('')
    setMediaFeedback('')

    const originalUrl = externalVideoUrl.trim()
    const videoId = getYouTubeVideoId(originalUrl)

    if (!videoId) {
      setMediaError(
        'Enter a valid YouTube URL for a watch page, youtu.be link, Shorts, Live or embed video.'
      )
      return
    }

    localStorage.removeItem('diraflow_studio_theatre_asset_id')
    localStorage.setItem('diraflow_studio_theatre_external_video', originalUrl)
    sessionStorage.setItem('diraflow_studio_theatre_watching_video', '1')

    const title = `YouTube video (${videoId})`

    setMediaPreview({
      id: `external-youtube-${videoId}`,
      originalFilename: title,
      mimeType: 'video/youtube',
      url: `https://www.youtube-nocookie.com/embed/${videoId}`,
      externalUrl: originalUrl,
      external: true,
      objectUrl: false,
    })

    setExternalVideoUrl('')
    setActivePage('Studio Theatre')
    await recordStudioExternalView(originalUrl, title)
  }

async function handleMediaPreview(asset) {
    setMediaError('')
    setMediaFeedback('Requesting a secure file link...')

    try {
      const payload = await apiRequest(
        `/api/assets/${encodeURIComponent(asset.id)}/download-url`
      )

      if (!payload?.success) {
        throw new Error('The server did not return a valid file link.')
      }

      if (payload.localFile && payload.fileUrl) {
        setMediaFeedback('Loading protected local file...')
        const token = getStoredToken()
  const organizationId = localStorage.getItem('organizationId') || ''
  const workspaceId = localStorage.getItem('workspaceId') || ''
        const headers = {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(organizationId ? { 'x-organization-id': organizationId } : {}),
          ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}),
        }
        const response = await fetch(`${API_BASE_URL}${payload.fileUrl}`, { headers })

        if (!response.ok) {
          let errorPayload = null
          try {
            errorPayload = await response.json()
          } catch {
            errorPayload = null
          }
          throw new Error(
            errorPayload?.message || `File retrieval failed (${response.status}).`
          )
        }

        const objectUrl = URL.createObjectURL(await response.blob())
        setMediaPreview({ ...asset, url: objectUrl, objectUrl: true })
      } else {
        if (!payload.downloadUrl) {
          throw new Error('The server did not return a download link.')
        }
        setMediaPreview({ ...asset, url: payload.downloadUrl, objectUrl: false })
      }

      localStorage.removeItem('diraflow_studio_theatre_external_video')
      localStorage.setItem('diraflow_studio_theatre_asset_id', asset.id)

      if ((asset.mimeType || '').startsWith('video/')) {
        sessionStorage.setItem('diraflow_studio_theatre_watching_video', '1')
      } else {
        sessionStorage.removeItem('diraflow_studio_theatre_watching_video')
      }
      setMediaFeedback('')
      await recordStudioView(asset)
      setActivePage('Studio Theatre')
    } catch (error) {
      setMediaFeedback('')
      setMediaError(error.message || 'Unable to open this asset.')
    }
  }

  async function loadStudioPreferences() {
    try {
      const payload = await apiRequest('/api/studio/preferences')
      if (payload?.success) setStudioPreferences(payload.preferences || [])
    } catch (error) {
      setMediaError(error.message || 'Could not load Studio Theatre preferences.')
    }
  }

  async function recordStudioView(asset) {
    try {
      await apiRequest('/api/studio/preferences/view', {
        method: 'POST',
        body: { mediaAssetId: asset.id, title: asset.originalFilename },
      })
      await loadStudioPreferences()
    } catch (error) {
      setMediaError(error.message || 'The view could not be saved.')
    }
  }

  async function recordStudioExternalView(externalUrl, title) {
    try {
      await apiRequest('/api/studio/preferences/view', {
        method: 'POST',
        body: { externalUrl, title },
      })
      await loadStudioPreferences()
    } catch (error) {
      setMediaError(error.message || 'The external video view could not be saved.')
    }
  }

  async function openStudioPreference(preference) {
    if (!preference) return

    setMediaError('')
    setMediaFeedback('')

    if (preference.externalUrl) {
      const videoId = getYouTubeVideoId(preference.externalUrl)

      if (!videoId) {
        setMediaError('This saved external video link is no longer supported.')
        return
      }

      const title = preference.title || `YouTube video (${videoId})`

      localStorage.removeItem('diraflow_studio_theatre_asset_id')
      localStorage.setItem('diraflow_studio_theatre_external_video', preference.externalUrl)
      sessionStorage.setItem('diraflow_studio_theatre_watching_video', '1')

      setMediaPreview({
        id: `external-youtube-${videoId}`,
        originalFilename: title,
        mimeType: 'video/youtube',
        url: `https://www.youtube-nocookie.com/embed/${videoId}`,
        externalUrl: preference.externalUrl,
        external: true,
        objectUrl: false,
      })

      setActivePage('Studio Theatre')
      await recordStudioExternalView(preference.externalUrl, title)
      return
    }

    if (!preference.mediaAssetId) {
      setMediaError('This history entry has no reopenable media source.')
      return
    }

    let asset = mediaAssetsRef.current.find(
      (item) => item.id === preference.mediaAssetId
    )

    if (!asset) {
      setMediaFeedback('Finding the saved asset in your workspace...')

      try {
        const collected = [...mediaAssetsRef.current]
        let offset = collected.length
        let found = null
        let hasMore = true

        while (hasMore && !found) {
          const payload = await apiRequest(
            `/api/assets/?limit=100&offset=${offset}`
          )
          const page = Array.isArray(payload?.assets) ? payload.assets : []

          collected.push(...page)
          found = page.find((item) => item.id === preference.mediaAssetId) || null

          offset += page.length
          hasMore = payload?.hasMore === true && page.length > 0
        }

        const uniqueAssets = Array.from(
          new Map(collected.map((item) => [item.id, item])).values()
        )

        mediaAssetsRef.current = uniqueAssets
        setMediaAssets(uniqueAssets)
        asset = found
      } catch (error) {
        setMediaFeedback('')
        setMediaError(error.message || 'Unable to find this saved workspace asset.')
        return
      }
    }

    setMediaFeedback('')

    if (!asset) {
      setMediaError('This asset is no longer available in your workspace.')
      return
    }

    await handleMediaPreview(asset)
  }
  async function toggleStudioFavourite(preferenceId, isFavourite) {
    try {
      await apiRequest('/api/studio/preferences/favourite', {
        method: 'POST',
        body: { preferenceId, isFavourite },
      })
      await loadStudioPreferences()
    } catch (error) {
      setMediaError(error.message || 'The favourite could not be saved.')
    }
  }

  async function loadLiveNews() {
    setLiveNewsLoading(true)
    setLiveNewsError('')
    try {
      const payload = await apiRequest('/api/live-news')
      if (!payload?.success) throw new Error('The Live News workspace returned an invalid response.')
      setLiveNews(payload)
    } catch (error) {
      setLiveNewsError(error.message || 'Unable to load Live News.')
    } finally {
      setLiveNewsLoading(false)
    }
  }

  async function loadLiveNewsCampaigns() {
    setLiveNewsCampaignsLoading(true)
    setLiveNewsCampaignsError('')
    try {
      const payload = await apiRequest('/api/live-news/commercial-campaigns')
      if (!payload?.success || !Array.isArray(payload.campaigns)) {
        throw new Error('The commercial campaigns endpoint returned an invalid response.')
      }
      setLiveNewsCampaigns(payload.campaigns)
    } catch (error) {
      setLiveNewsCampaignsError(error.message || 'Unable to load commercial campaigns.')
    } finally {
      setLiveNewsCampaignsLoading(false)
    }
  }

  async function loadLiveNewsCampaignAssets() {
    setLiveNewsCampaignAssetsLoading(true)
    setLiveNewsCampaignAssetsError('')
    try {
      const payload = await apiRequest('/api/video/commercial-assets?limit=100&offset=0')
      if (!payload?.success || !Array.isArray(payload.assets)) {
        throw new Error('The approved advertisement assets endpoint returned an invalid response.')
      }
      setLiveNewsCampaignAssets(payload.assets)
    } catch (error) {
      setLiveNewsCampaignAssetsError(error.message || 'Unable to load approved advertisement assets.')
    } finally {
      setLiveNewsCampaignAssetsLoading(false)
    }
  }

  async function submitLiveNewsCampaign(event) {
    event.preventDefault()
    setLiveNewsCampaignsError('')
    setLiveNewsCampaignsFeedback('')

    if (!liveNewsCampaignForm.creativeAssetId) {
      setLiveNewsCampaignsError('Select an approved advertisement asset.')
      return
    }

    setLiveNewsCampaignSubmitting(true)
    try {
      const payload = await apiRequest('/api/live-news/commercial-campaigns', {
        method: 'POST',
        body: {
          ...liveNewsCampaignForm,
          startsAt: new Date(liveNewsCampaignForm.startsAt).toISOString(),
          endsAt: new Date(liveNewsCampaignForm.endsAt).toISOString(),
        },
      })

      if (!payload?.success) {
        throw new Error(payload?.error || 'The campaign could not be submitted.')
      }

      setLiveNewsCampaignForm({
        advertiserName: '',
        name: '',
        creativeAssetId: '',
        advertiserType: 'BUSINESS',
        advertisingPurpose: '',
        advertDescription: '',
        startsAt: '',
        endsAt: '',
      })
      setLiveNewsCampaignsFeedback('Campaign submitted. It is awaiting policy review and final commercial approval.')
      await loadLiveNewsCampaigns()
    } catch (error) {
      setLiveNewsCampaignsError(error.message || 'Unable to submit the commercial campaign.')
    } finally {
      setLiveNewsCampaignSubmitting(false)
    }
  }

  async function reviewLiveNewsCampaignPolicy(campaignId, decision) {
    const reason = (liveNewsCampaignReasons[`policy:${campaignId}`] || '').trim()
    if (!reason) {
      setLiveNewsCampaignsError('Enter a reason for the policy review decision.')
      return
    }

    const actionKey = `policy:${campaignId}`
    setLiveNewsCampaignsError('')
    setLiveNewsCampaignsFeedback('')
    setLiveNewsCampaignAction((current) => ({ ...current, [actionKey]: true }))

    try {
      const payload = await apiRequest(
        `/api/live-news/commercial-campaigns/${encodeURIComponent(campaignId)}/policy-review`,
        { method: 'POST', body: { decision, reason } }
      )
      if (!payload?.success) {
        throw new Error(payload?.error || 'The policy review could not be recorded.')
      }

      setLiveNewsCampaignReasons((current) => ({ ...current, [`policy:${campaignId}`]: '' }))
      setLiveNewsCampaignsFeedback('Policy review recorded.')
      await loadLiveNewsCampaigns()
    } catch (error) {
      setLiveNewsCampaignsError(error.message || 'Unable to record the policy review.')
    } finally {
      setLiveNewsCampaignAction((current) => ({ ...current, [actionKey]: false }))
    }
  }

  async function approveLiveNewsCampaign(campaignId) {
    const actionKey = `approve:${campaignId}`
    setLiveNewsCampaignsError('')
    setLiveNewsCampaignsFeedback('')
    setLiveNewsCampaignAction((current) => ({ ...current, [actionKey]: true }))

    try {
      const payload = await apiRequest(
        `/api/live-news/commercial-campaigns/${encodeURIComponent(campaignId)}/approve`,
        { method: 'POST' }
      )
      if (!payload?.success) {
        throw new Error(payload?.error || 'The campaign could not be approved.')
      }

      setLiveNewsCampaignsFeedback('Final commercial approval recorded.')
      await loadLiveNewsCampaigns()
    } catch (error) {
      setLiveNewsCampaignsError(error.message || 'Unable to approve the campaign.')
    } finally {
      setLiveNewsCampaignAction((current) => ({ ...current, [actionKey]: false }))
    }
  }

  async function rejectLiveNewsCampaign(campaignId) {
    const reason = (liveNewsCampaignReasons[`reject:${campaignId}`] || '').trim()
    if (!reason) {
      setLiveNewsCampaignsError('Enter a reason before rejecting the campaign.')
      return
    }

    const actionKey = `reject:${campaignId}`
    setLiveNewsCampaignsError('')
    setLiveNewsCampaignsFeedback('')
    setLiveNewsCampaignAction((current) => ({ ...current, [actionKey]: true }))

    try {
      const payload = await apiRequest(
        `/api/live-news/commercial-campaigns/${encodeURIComponent(campaignId)}/reject`,
        { method: 'POST', body: { reason } }
      )
      if (!payload?.success) {
        throw new Error(payload?.error || 'The campaign could not be rejected.')
      }

      setLiveNewsCampaignReasons((current) => ({ ...current, [`reject:${campaignId}`]: '' }))
      setLiveNewsCampaignsFeedback('Campaign rejection recorded.')
      await loadLiveNewsCampaigns()
    } catch (error) {
      setLiveNewsCampaignsError(error.message || 'Unable to reject the campaign.')
    } finally {
      setLiveNewsCampaignAction((current) => ({ ...current, [actionKey]: false }))
    }
  }

  async function addLiveNewsSource(event) {
    event.preventDefault()
    setLiveNewsError('')
    try {
      await apiRequest('/api/live-news/sources', {
        method: 'POST',
        body: JSON.stringify(liveNewsSourceForm),
      })
      setLiveNewsSourceForm({
        name: '',
        sourceUrl: '',
        feedUrl: '',
        sourceType: 'INTERNATIONAL',
      })
      await loadLiveNews()
    } catch (error) {
      setLiveNewsError(error.message || 'Unable to add the authorised news source.')
    }
  }

  async function ingestLiveNewsSource(sourceId) {
    setLiveNewsError('')
    setLiveNewsIngestingSources((current) => ({ ...current, [sourceId]: true }))
    setLiveNewsSourceErrors((current) => ({ ...current, [sourceId]: '' }))

    try {
      const result = await apiRequest(`/api/live-news/sources/${encodeURIComponent(sourceId)}/ingest`, {
        method: 'POST',
      })

      if (!result?.success) {
        throw new Error('The source ingestion returned an invalid response.')
      }

      setLiveNewsIngestionResults((current) => ({
        ...current,
        [sourceId]: {
          ingested: Number(result.ingested || 0),
          deduplicated: Number(result.deduplicated || 0),
          feedItems: Number(result.feedItems || 0),
          completedAt: new Date().toISOString(),
        },
      }))

      await loadLiveNews()
    } catch (error) {
      setLiveNewsSourceErrors((current) => ({
        ...current,
        [sourceId]: error.message || 'Unable to ingest the news source.',
      }))
    } finally {
      setLiveNewsIngestingSources((current) => ({ ...current, [sourceId]: false }))
    }
  }
  async function configureLiveNewsSource(source, pollingEnabled) {
    setLiveNewsError('')
    try {
      await apiRequest(`/api/live-news/sources/${encodeURIComponent(source.id)}`, {
        method: 'PATCH',
        body: {
          pollingEnabled,
          pollIntervalSeconds: source.pollIntervalSeconds || 900,
        },
      })
      await loadLiveNews()
    } catch (error) {
      setLiveNewsError(error.message || 'Unable to update the news source.')
    }
  }

  async function changeLiveNewsStoryStatus(storyId, status, note = '') {
    setLiveNewsError('')
    try {
      await apiRequest(`/api/live-news/stories/${encodeURIComponent(storyId)}/status`, {
        method: 'POST',
        body: { status, note },
      })
      await loadLiveNews()
    } catch (error) {
      setLiveNewsError(error.message || 'Unable to change the story status.')
    }
  }

  async function runLiveNewsEditionAction(editionId, action, note = '') {
    setLiveNewsError('')
    setLiveNewsEditionAction((current) => ({ ...current, [editionId]: action }))

    try {
      const endpoint = action === 'PREPARE'
        ? 'prepare'
        : action === 'APPROVE'
          ? 'approve'
          : 'reject'

      const result = await apiRequest(
        `/api/live-news/editions/${encodeURIComponent(editionId)}/${endpoint}`,
        {
          method: 'POST',
          body: { note },
        }
      )

      if (!result?.success) {
        throw new Error(result?.error || 'The edition action could not be completed.')
      }

      await loadLiveNews()
    } catch (error) {
      setLiveNewsError(error.message || 'Unable to update the bulletin edition.')
    } finally {
      setLiveNewsEditionAction((current) => ({ ...current, [editionId]: '' }))
    }
  }
  async function handleMediaDelete(asset) {
    const confirmed = window.confirm(
      `Delete "${asset.originalFilename}"? This action removes the stored file when applicable.`
    )

    if (!confirmed) return

    setMediaError('')
    setMediaFeedback('Deleting asset...')

    try {
      await apiRequest(`/api/assets/${encodeURIComponent(asset.id)}`, {
        method: 'DELETE',
      })

      if (mediaPreview?.id === asset.id) {
        setMediaPreview(null)
        localStorage.removeItem('diraflow_studio_theatre_asset_id')
      }

      setMediaFeedback(`Deleted: ${asset.originalFilename}`)
      await loadMediaAssets()
    } catch (error) {
      setMediaFeedback('')
      setMediaError(error.message || 'Unable to delete this asset.')
    }
  }

  async function handleAdvertisementClassification(asset) {
    if (
      !asset?.id ||
      !asset.mimeType?.toLowerCase().startsWith('video/')
    ) {
      return
    }

    const isAdvertisement = asset.isAdvertisement !== true
    if (
      isAdvertisement &&
      (asset.status !== 'AVAILABLE' || asset.contentStatus !== 'APPROVED')
    ) {
      return
    }

    if (
      isAdvertisement &&
      !window.confirm(
        `Mark "${asset.originalFilename}" as an advertisement? It will be available for commercial-break selections.`
      )
    ) {
      return
    }

    setMediaError('')
    setMediaFeedback(
      `${isAdvertisement ? 'Marking' : 'Unmarking'} advertisement...`
    )

    try {
      const payload = await apiRequest(
        `/api/assets/${encodeURIComponent(asset.id)}/advertisement`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isAdvertisement }),
        }
      )
      if (!payload?.success || !payload.asset) {
        throw new Error('The advertisement status was not updated.')
      }

      setMediaAssets((current) => {
        const updated = current.map((item) =>
          item.id === asset.id ? { ...item, ...payload.asset } : item
        )
        mediaAssetsRef.current = updated
        return updated
      })
      setVideoAssociationCandidate((current) =>
        current?.id === asset.id
          ? { ...current, ...payload.asset }
          : current
      )
      setMediaFeedback(
        `${asset.originalFilename} ${isAdvertisement ? 'marked as' : 'removed from'} advertisements.`
      )
      if (!isAdvertisement && commercialAssetIdsRef.current.includes(asset.id)) {
        await handleCommercialAssetSelectionChange(
          commercialAssetIdsRef.current.filter((id) => id !== asset.id)
        )
      }
      await loadApprovedCommercialAssets({
        search: commercialLibrarySearch,
      })
    } catch (error) {
      setMediaFeedback('')
      setMediaError(error.message || 'Unable to update advertisement status.')
    }
  }

  async function handleUseMediaAssetInCreateContent(asset) {
    if (!asset?.id || asset.status !== 'AVAILABLE') return
    const operation = beginDocumentOperation()
    if (!operation) return
    const formRevision = formRevisionRef.current
    const originPage = activePageRef.current

    setScriptUploadLoading(true)
    setProcessingMediaAssetId(asset.id)
    setScriptUploadProgress(null)
    setScriptUploadError('')
    setScriptUploadMessage('Connecting the existing Media Library document...')
    setPendingExtractedScript(null)

    try {
      const token = getStoredToken()
      const organizationId = localStorage.getItem('organizationId') || ''
      const workspaceId = localStorage.getItem('workspaceId') || ''
      const headers = {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(organizationId ? { 'x-organization-id': organizationId } : {}),
        ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}),
      }

      const { response: importResponse, payload: imported } = await fetchJsonWithTimeout(
        `${API_BASE_URL}/api/library/import-asset`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            assetId: asset.id,
            title: asset.originalFilename,
          }),
          signal: operation.signal,
        }
      )

      if (!importResponse.ok || !imported?.success || !imported?.item?.id) {
        throw new DocumentJobError(
          imported?.message || 'Could not connect this asset to Library.',
          { kind: imported?.code === 'DUPLICATE_DOCUMENT' ? 'duplicate' : 'import-failed' }
        )
      }

      const itemId = imported.item.id
      setScriptUploadMessage('Document connected. Queueing extraction...')

      const { response: extractResponse, payload: extraction } = await fetchJsonWithTimeout(
        `${API_BASE_URL}/api/library/${itemId}/extract`,
        { method: 'POST', headers, signal: operation.signal }
      )

      if (!extractResponse.ok || !extraction?.success || !extraction?.job?.id) {
        throw new Error(extraction?.message || 'Could not queue document extraction.')
      }

      const completedJob = await pollDocumentJob({
        jobId: extraction.job.id,
        statusUrl: `${API_BASE_URL}/api/library/jobs/${extraction.job.id}`,
        headers,
        signal: operation.signal,
        onJob: (job) => showDocumentJobProgress(job, operation.id),
      })

      const versionId = completedJob?.extractedVersion?.id
      if (!versionId) throw new Error('The completed extraction has no Library version.')

      const { response: textResponse, payload: extracted } = await fetchJsonWithTimeout(
        `${API_BASE_URL}/api/library/versions/${versionId}/text`,
        { headers, signal: operation.signal }
      )

      if (!textResponse.ok || !extracted?.success || typeof extracted.text !== 'string') {
        throw new Error(extracted?.message || 'Could not retrieve extracted document text.')
      }

      if (!isCurrentDocumentOperation(operation.id)) return
      const suggestedTitle = (asset.originalFilename || 'Untitled document')
        .replace(/\.[^.]+$/, '')
        .replace(/[_-]+/g, ' ')
        .trim()
      const suggestedDescription = extracted.text.replace(/\s+/g, ' ').trim().slice(0, 240)
      if (formRevision === formRevisionRef.current) {
        setForm((current) => ({
          ...current,
          title: current.title?.trim() ? current.title : suggestedTitle,
          description: current.description?.trim() ? current.description : suggestedDescription,
        }))
      }
      setScriptLibraryItemId(itemId)
      setScriptExtractedVersionId(versionId)
      setPendingExtractedScript({
        fileName: asset.originalFilename,
        text: extracted.text,
        wordCount: extracted.wordCount,
      })
      setScriptUploadMessage('Text extracted. Review it below before applying it.')
      if (activePageRef.current === originPage) {
        activePageRef.current = 'Create'
        setActivePage('Create')
      }
    } catch (error) {
      if (!isCurrentDocumentOperation(operation.id)) return
      const message = `${error.message || 'Could not use this Library document.'} Saved Media Library assets were not deleted.`
      resetCreateForm()
      setScriptUploadError(message)
    } finally {
      if (isCurrentDocumentOperation(operation.id)) {
        finishDocumentOperation(operation.id)
        setScriptUploadLoading(false)
        setProcessingMediaAssetId(null)
        setScriptUploadProgress(null)
      }
    }
  }
  async function loadVideoProjects() {
    try {
      const payload = await apiRequest('/api/video/projects')
      const projects = Array.isArray(payload?.projects) ? payload.projects : []
      setVideoProjects(projects)
      return projects
    } catch (error) {
      setVideoProjects([])
      setScriptUploadError(error.message || 'Could not load video projects.')
      return []
    }
  }
  async function handleStartVideoRender() {
    const sourceScript = script.trim()
    const programmeSeconds = Number(programmeDurationMinutes) * 60

    if (!sourceScript) {
      setRenderError('Add a programme script before rendering.')
      return
    }

    if (!Number.isInteger(programmeSeconds) || programmeSeconds < 60 || programmeSeconds > 45 * 60) {
      setRenderError('Programme duration must be between 1 and 45 minutes.')
      return
    }

    if (
      commercialAssetIds.length > 0 &&
      (
        commercialAssetsLoading ||
        commercialAssetsError ||
        selectedCommercialAssets.length !== commercialAssetIds.length
      )
    ) {
      setRenderError(
        commercialAssetsError ||
          'Wait for every selected advertisement video to be verified.'
      )
      return
    }
    const commercialRuntimeSeconds = selectedCommercialAssets.reduce(
      (total, asset) => total + asset.durationSeconds,
      0
    )
    const estimatedFinalRuntimeSeconds =
      programmeSeconds + commercialRuntimeSeconds

    if (estimatedFinalRuntimeSeconds > 60 * 60) {
      setRenderError('The final runtime, including advertisements, cannot exceed 60 minutes.')
      return
    }

       const paragraphs = sourceScript
      .split(/\n\s*\n/)
      .map(part => part.trim())
      .filter(Boolean)

    const chunks = []
    let pendingWords = []

    for (const paragraph of paragraphs) {
      const remaining = paragraph.split(/\s+/).filter(Boolean)

      while (remaining.length) {
        const room = 110 - pendingWords.length
        pendingWords.push(...remaining.splice(0, room))

        if (pendingWords.length >= 110) {
          chunks.push(pendingWords.join(' '))
          pendingWords = []
        }
      }

      if (pendingWords.length >= 65) {
        chunks.push(pendingWords.join(' '))
        pendingWords = []
      }
    }

    if (pendingWords.length) chunks.push(pendingWords.join(' '))

    if (!chunks.length || chunks.length > 500 || chunks.length > programmeSeconds) {
      setRenderError('The script cannot be divided into valid scenes for this duration.')
      return
    }

    const totalWords = chunks.reduce(
      (total, chunk) => total + chunk.split(/\s+/).length,
      0
    )

    const scenes = chunks.map((narration, index) => {
      const words = narration.split(/\s+/).length
      const durationSeconds = Math.max(
        1,
        Math.floor((words / totalWords) * programmeSeconds)
      )

      return {
        title: narration.split(/\s+/).slice(0, 8).join(' ').replace(/[.!?,;:]$/, ''),
        description: '',
        narration,
        durationSeconds,
      }
    })

    const allocatedBeforeLast = scenes
      .slice(0, -1)
      .reduce((total, scene) => total + scene.durationSeconds, 0)

    scenes[scenes.length - 1].durationSeconds =
      programmeSeconds - allocatedBeforeLast

    if (scenes[scenes.length - 1].durationSeconds < 1) {
      setRenderError('Scene durations could not be allocated safely.')
      return
    }

    setIsSubmittingRender(true)
    setRenderError('')
    setRenderJob(null)
    setRenderProgress(0)

    try {
      const firstLine = sourceScript
        .split(/\n/)
        .map(line => line.trim())
        .find(Boolean) || 'New video programme'

      const title = firstLine.slice(0, 100)

      const created = await apiRequest('/api/video/projects', {
        method: 'POST',
        body: JSON.stringify({
          title,
          description:
            `Programme: ${formatRuntime(programmeSeconds)}; ` +
            `advertisements: ${formatRuntime(commercialRuntimeSeconds)}; ` +
            `estimated final runtime: ${formatRuntime(estimatedFinalRuntimeSeconds)}.`,
          config: {
            fps: 30,
            resolution: '1080p',
            programmeDurationSeconds: programmeSeconds,
            scenes,
            commercialAssetIds,
            ttsProvider: 'murivo',
            language: murivoLanguage,
            speaker: Number(murivoSpeaker),
            speechSpeed: Number(murivoSpeed),
            script: sourceScript,
          },
        }),
      })

      const projectId = created?.project?.id
      if (!projectId) throw new Error('The video project was not created.')

      setSelectedVideoProjectId(projectId)

      if (scriptLibraryItemId) {
        await apiRequest(
          `/api/library/${scriptLibraryItemId}/projects/${projectId}`,
          {
            method: 'POST',
            body: JSON.stringify({}),
          }
        )
      }

      const queued = await apiRequest(
        `/api/video/projects/${projectId}/render`,
        {
          method: 'POST',
          body: JSON.stringify({}),
        }
      )

      const jobId = queued?.job?.id
      if (!jobId) throw new Error('The render job was not queued.')

      setRenderJob(queued.job)

      const deadline = Date.now() + 6 * 60 * 60 * 1000

      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 3000))

        const result = await apiRequest(`/api/video/jobs/${jobId}`)
        const job = result?.job

        if (!job) throw new Error('The render status could not be retrieved.')

        setRenderJob(job)
        setRenderProgress(Number(result.progress) || 0)

        if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(job.status)) {
          if (job.status !== 'COMPLETED') {
            throw new Error(job.errorMessage || `Render ${job.status.toLowerCase()}.`)
          }

          setRenderProgress(100)
          break
        }
      }

      if (Date.now() >= deadline) {
        throw new Error('Render monitoring timed out. The job may still be running; check its status in the project.')
      }
    } catch (error) {
      setRenderError(error.message || 'Could not start the video render.')
    } finally {
      setIsSubmittingRender(false)
    }
  }
  async function handleSavePreparedScript() {
    const preparedScript = activePage === 'Create' ? form.body : script
    if (!scriptLibraryItemId || !scriptExtractedVersionId || !preparedScript.trim()) {
      setScriptUploadError('Import and extract a document before saving a prepared script.')
      return
    }

    setScriptUploadLoading(true)
    setScriptUploadError('')
    setScriptUploadMessage('Saving reviewed script to Library...')

    try {
      const token = getStoredToken()
      const organizationId = localStorage.getItem('organizationId') || ''
      const workspaceId = localStorage.getItem('workspaceId') || ''
      const headers = {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(organizationId ? { 'x-organization-id': organizationId } : {}),
        ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}),
      }

      const response = await fetch(
        `${API_BASE_URL}/api/library/${scriptLibraryItemId}/prepare`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            text: preparedScript,
            parentVersionId: scriptExtractedVersionId,
          }),
        }
      )
      const payload = await response.json()

      if (!response.ok || !payload?.success || !payload?.version?.id) {
        throw new Error(payload?.error ||
        payload?.message || 'Could not save the prepared script.')
      }

      if (selectedVideoProjectId) {
        const linkResponse = await fetch(API_BASE_URL + '/api/library/' + scriptLibraryItemId + '/projects/' + selectedVideoProjectId, { method: 'POST', headers })
        const linkPayload = await linkResponse.json()
        if (!linkResponse.ok || !linkPayload?.success) {
          throw new Error(linkPayload?.error || 'Prepared script saved, but project linking failed.')
        }
      }
if (activePage === 'Create') {
        setScript(preparedScript)
      }
      setScriptUploadMessage(
        `Prepared script saved to Library as version ${payload.version.versionNumber}.`
      )
    } catch (error) {
      setScriptUploadError(error.message || 'Could not save the prepared script.')
      setScriptUploadMessage('')
    } finally {
      setScriptUploadLoading(false)
    }
  }
  function handleScriptDocumentFileSelection(event) {
    const file = event.target.files?.[0]
    if (!file) return

    const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase()
    if (!['.docx', '.pdf', '.txt'].includes(extension)) {
      setPendingExtractedScript(null)
      setScriptUploadStage(0)
      setSelectedScriptDocumentFile(null)
      setScriptDocumentTitle('')
      setScriptDocumentDescription('')
      setScriptUploadError('Choose a DOCX, PDF or TXT document.')
      return
    }

    const title = file.name.slice(0, file.name.lastIndexOf('.')).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
    const documentType = extension === '.docx' ? 'Word' : extension === '.pdf' ? 'PDF' : 'text'
    setSelectedScriptDocumentFile(file)
    setScriptDocumentUploaded(false)
    setScriptLibraryItemId(null)
    setScriptExtractedVersionId(null)
    setScriptDocumentTitle(title)
    setScriptDocumentDescription('Original ' + documentType + ' document uploaded as ' + file.name + '.')
    setScriptUploadError('')
    setScriptUploadMessage('')
  }
  async function handleUploadSelectedScriptDocument() {
    const file = selectedScriptDocumentFile
    if (!file || documentOperationRef.current.active) return

    if (!scriptDocumentTitle.trim()) {
      setScriptUploadError('A document title is required.')
      return
    }

    setScriptUploadProgress(null)
    setScriptUploadError('')
    setScriptUploadMessage('')
    setPendingExtractedScript(null)
    setScriptLibraryItemId(null)
    setScriptExtractedVersionId(null)
    setScriptDocumentUploaded(false)

    const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase()
    if (!['.docx', '.pdf', '.txt'].includes(extension)) {
      setScriptUploadError('Choose a DOCX, PDF or TXT document.')
      return
    }

    if (!file.size || file.size > 50 * 1024 * 1024) {
      setScriptUploadError('The document must be non-empty and no larger than 50 MB.')
      return
    }

    const operation = beginDocumentOperation()
    if (!operation) return
    setScriptUploadStage(1)
    setScriptUploadLoading(true)

    try {
      setScriptUploadMessage('Uploading document...')
      const formData = new FormData()
      formData.append('file', file)
      formData.append('title', scriptDocumentTitle.trim())
      formData.append('description', scriptDocumentDescription.trim())

      const token = getStoredToken()
      const organizationId = localStorage.getItem('organizationId') || ''
      const workspaceId = localStorage.getItem('workspaceId') || ''
      const headers = {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(organizationId ? { 'x-organization-id': organizationId } : {}),
        ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}),
      }

      const { response: uploadResponse, payload: uploaded } = await fetchJsonWithTimeout(
        `${API_BASE_URL}/api/library/upload`,
        {
          method: 'POST',
          headers,
          body: formData,
          signal: operation.signal,
        }
      )

      if (!uploadResponse.ok || !uploaded?.success || !uploaded?.item?.id) {
        const duplicate = uploaded?.code === 'DUPLICATE_DOCUMENT'
        const message = duplicate
          ? 'Duplicate document: ' + (uploaded.duplicate?.title || scriptDocumentTitle) + ' already exists in ' + (uploaded.duplicate?.location || 'the Library') + '.'
          : uploaded?.message || 'Could not save the original document to Library.'
        throw new DocumentJobError(message, { kind: duplicate ? 'duplicate' : 'upload-failed' })
      }

      if (!isCurrentDocumentOperation(operation.id)) return
      setScriptLibraryItemId(uploaded.item.id)
      setScriptUploadStage(2)
      setScriptDocumentUploaded(true)
      setScriptUploadMessage('Document uploaded successfully to Project Library. Ready to extract.')
    } catch (error) {
      if (!isCurrentDocumentOperation(operation.id)) return
      if (error.kind === 'duplicate') {
        const message = error.message
        resetCreateForm()
        setScriptUploadError(message)
      } else {
        setScriptUploadStage(-1)
        setScriptUploadError(error.message || 'Document upload failed.')
        setScriptUploadMessage('')
      }
    } finally {
      if (isCurrentDocumentOperation(operation.id)) {
        finishDocumentOperation(operation.id)
        setScriptUploadLoading(false)
      }
    }
  }

  async function handleExtractUploadedScriptDocument() {
    const file = selectedScriptDocumentFile
    const itemId = scriptLibraryItemId
    if (!file || !itemId || !scriptDocumentUploaded) return
    const operation = beginDocumentOperation()
    if (!operation) return
    const formRevision = formRevisionRef.current

    setScriptUploadProgress(null)
    setScriptUploadError('')
    setScriptUploadMessage('')
    setPendingExtractedScript(null)
    setScriptExtractedVersionId(null)
    setScriptUploadStage(3)
    setScriptUploadLoading(true)

    try {
      const token = getStoredToken()
      const organizationId = localStorage.getItem('organizationId') || ''
      const workspaceId = localStorage.getItem('workspaceId') || ''
      const headers = {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(organizationId ? { 'x-organization-id': organizationId } : {}),
        ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}),
      }

      setScriptUploadMessage('Queueing document extraction...')
      const { response: extractResponse, payload: extraction } = await fetchJsonWithTimeout(
        `${API_BASE_URL}/api/library/${itemId}/extract`,
        {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          signal: operation.signal,
        }
      )
      if (!extractResponse.ok || !extraction?.success || !extraction?.job?.id) {
        throw new Error(extraction?.message || 'Could not queue document extraction.')
      }
      const jobId = extraction.job.id
      const completedJob = await pollDocumentJob({
        jobId,
        statusUrl: `${API_BASE_URL}/api/library/jobs/${jobId}`,
        headers,
        signal: operation.signal,
        onJob: (job) => showDocumentJobProgress(job, operation.id),
      })

      if (!completedJob?.extractedVersion?.id) {
        throw new Error('The completed extraction has no Library version.')
      }

      const versionId = completedJob.extractedVersion.id
      setScriptUploadMessage('Extraction complete. Loading text for review...')

      const { response: textResponse, payload: extracted } = await fetchJsonWithTimeout(
        `${API_BASE_URL}/api/library/versions/${versionId}/text`,
        { headers, signal: operation.signal }
      )

      if (!textResponse.ok || !extracted?.success || typeof extracted.text !== 'string') {
        throw new Error(extracted?.message || 'Could not retrieve extracted script text.')
      }

      if (!isCurrentDocumentOperation(operation.id)) return
      setScriptExtractedVersionId(versionId)

      const extractedTitle = scriptDocumentTitle.trim() || file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
      const extractedDescription = extracted.text.replace(/\s+/g, ' ').trim().slice(0, 320)

      if (formRevision === formRevisionRef.current) {
        setForm((current) => ({
          ...current,
          title: current.title.trim() ? current.title : extractedTitle,
          description: current.description.trim() ? current.description : extractedDescription,
        }))
      }

      setScriptDocumentDescription(extractedDescription)

      setPendingExtractedScript({
        fileName: file.name,
        text: extracted.text,
        wordCount: extracted.wordCount,
      })
      setScriptUploadMessage('Text extracted. Review it below before replacing your current script.')
    } catch (error) {
      if (!isCurrentDocumentOperation(operation.id)) return
      const message = `${error.message || 'Document extraction failed.'} Saved Media Library assets were not deleted.`
      resetCreateForm()
      setScriptUploadError(message)
    } finally {
      if (isCurrentDocumentOperation(operation.id)) {
        finishDocumentOperation(operation.id)
        setScriptUploadLoading(false)
        setScriptUploadProgress(null)
      }
    }
  }

  function renderScriptUploadStages() {
  const failed = Boolean(scriptUploadError)
  const stage = pendingExtractedScript ? 4 : scriptUploadStage
  const stages = ['Selected', 'Uploading', 'Uploaded', 'Extracting', 'Ready for review']

  return (
    <div className="script-upload-stages" aria-label="Document upload progress">
      {stages.map((label, index) => (
        <div
          key={label}
          className={`script-upload-stage ${index < stage ? 'complete' : ''} ${index === stage && !failed ? 'active' : ''}`}
        >
          <span>{index < stage ? '✓' : index + 1}</span>
          <small>{label}</small>
        </div>
      ))}
      {failed && <p className="script-upload-stage-error">{scriptUploadError}</p>}
    </div>
  )
}

  function applyExtractedScript() {
    if (!pendingExtractedScript) return
    setScript(pendingExtractedScript.text)
    updateCreateFormFromUser((current) => ({ ...current, body: pendingExtractedScript.text }))
    setScriptUploadMessage(`Script loaded from ${pendingExtractedScript.fileName}. The original and extracted versions remain in Library.`)
    setScriptUploadError('')
    setPendingExtractedScript(null)
  }
  const [scriptObjective, setScriptObjective] = useState(
    'Business presentation'
  )

  const [podcastForm, setPodcastForm] = useState({
    title: '',
    format: 'Interview',
    persona: 'Professional Executive',
    language: 'UK English',
    production: 'Audio and video',
    topic: '',
    brief: '',
  })

  const [savedPodcastPlans, setSavedPodcastPlans] = useState(() => {
    try {
      const stored = localStorage.getItem('diraflow_podcast_plans')
      return stored ? JSON.parse(stored) : []
    } catch {
      return []
    }
  })

  const [receptionistForm, setReceptionistForm] = useState(() => {
    const defaults = {
      businessName: '',
      greeting: 'Good morning, Joan speaking. How may I help you today?',
      instructions: "Greeting and enquiry identification: Announce the configured business name first, then deliver the configured opening greeting exactly once. Listen to the caller and identify the purpose of the enquiry. Ask concise follow-up questions when necessary.\n\nProduct and service enquiries: Use approved company information and FAQs. Never invent prices, product features, policies or commitments. If information is unavailable or uncertain, offer to refer the enquiry to the appropriate staff member.\n\nManagers and staff: Identify the appropriate person and attempt to route the call only when a call-routing service is connected and the action is available.\n\nUnanswered calls and messages: If the intended recipient is unavailable, explain politely and offer to take a message. Collect only necessary details, subject to the company privacy policy and caller consent. Do not claim that a message was delivered unless delivery is confirmed.\n\nUrgent and sensitive enquiries: Refer urgent matters to an appropriate human contact according to the configured escalation procedure. Do not make unauthorised decisions or promises.\n\nProfessional conduct and privacy: Remain courteous, calm and concise. Protect confidential information and never claim that a call was transferred or an action completed unless it actually succeeded.",
      routeTo: 'Production team',
      captureContact: true,
      escalateUrgent: true,
    }
    try {
      const stored = localStorage.getItem('diraflow_receptionist_config')
      return stored ? { ...defaults, ...JSON.parse(stored) } : defaults
    } catch {
      return defaults
    }
  })

  const [workspaceNotice, setWorkspaceNotice] = useState('')
  const [receptionistPreview, setReceptionistPreview] = useState('')
  const [receptionistGuidancePreview, setReceptionistGuidancePreview] = useState('')
  const [receptionistMessages, setReceptionistMessages] = useState([])
  const [receptionistInput, setReceptionistInput] = useState('')
  const [receptionistSending, setReceptionistSending] = useState(false)
  const [receptionistChatError, setReceptionistChatError] = useState('')

  const handleReceptionistSend = async () => {
    const message = receptionistInput.trim()

    if (!message || receptionistSending) return

    setReceptionistInput('')
    setReceptionistChatError('')
    setReceptionistMessages((previous) => [
      ...previous,
      { role: 'caller', text: message },
    ])
    setReceptionistSending(true)

    try {
      const result = await apiRequest('/api/receptionist/simulate', {
        method: 'POST',
        body: JSON.stringify({
          message,
          config: receptionistForm,
        }),
      })

      setReceptionistMessages((previous) => [
        ...previous,
        {
          role: 'receptionist',
          text: result.reply || 'No response was returned.',
          category: result.category || 'general',
          escalation: Boolean(result.escalation),
          notice: result.notice || '',
        },
      ])
    } catch (error) {
      setReceptionistChatError(
        error.message || 'Unable to simulate a response. Check your login and backend server.'
      )
    } finally {
      setReceptionistSending(false)
    }
  }

  const [scriptAudience, setScriptAudience] = useState(
    'Business decision makers'
  )

  const [scriptTone, setScriptTone] = useState(
    'Professional'
  )

  const [productionMode, setProductionMode] = useState(
    'VIDEO'
  )

  const [aspectRatio, setAspectRatio] = useState(
    '16:9'
  )

  const [background, setBackground] = useState(
    'DiraFlow Professional'
  )

  const [captions, setCaptions] = useState(true)
  const [generationStarted, setGenerationStarted] = useState(false)
  const [programmeDurationMinutes, setProgrammeDurationMinutes] = useState(1)
  const estimatedProgrammeSeconds = Number(programmeDurationMinutes) * 60
  const estimatedCommercialSeconds = selectedCommercialAssets.reduce(
    (total, asset) => total + Number(asset.durationSeconds || 0),
    0
  )
  const estimatedFinalRuntimeSeconds =
    estimatedProgrammeSeconds + estimatedCommercialSeconds
  const [renderJob, setRenderJob] = useState(null)
  const [renderProgress, setRenderProgress] = useState(0)
  const [renderError, setRenderError] = useState('')
  const [isSubmittingRender, setIsSubmittingRender] = useState(false)
  const [isGeneratingScript, setIsGeneratingScript] =
    useState(false)

  const [isVoicePreviewing, setIsVoicePreviewing] =
    useState(false)
  const [previewingVoiceId, setPreviewingVoiceId] =
    useState(null)

  const [previewLanguage, setPreviewLanguage] = useState('UK English')
  const [previewSpeed, setPreviewSpeed] = useState('1')

  const previewLanguageSettings = {
    'UK English': {
      speed: 1,
      sample: 'Hello, welcome to DiraFlow MediaAI. This is a voice preview.',
    },
    'American English': {
      speed: 1,
      sample: 'Hello, welcome to DiraFlow MediaAI. This is a voice preview.',
    },
    French: {
      speed: 0.85,
      sample: 'Bonjour et bienvenue sur DiraFlow MediaAI. Ceci est un aper\u00e7u vocal.',
    },
    Spanish: {
      speed: 0.85,
      sample: 'Hola y bienvenido a DiraFlow MediaAI. Esta es una prueba de voz.',
    },
    Portuguese: {
      speed: 0.7,
      sample: 'Ol\u00e1, bem-vindo ao DiraFlow MediaAI. Esta \u00e9 uma pr\u00e9via de voz.',
    },
    Swahili: {
      speed: 0.7,
      sample: 'Karibu kwenye DiraFlow MediaAI. Huu ni mfano wa sauti.',
    },
    Arabic: {
      speed: 0.75,
      sample: '\u0645\u0631\u062d\u0628\u064b\u0627 \u0628\u0643\u0645 \u0641\u064a DiraFlow MediaAI. \u0647\u0630\u0647 \u0645\u0639\u0627\u064a\u0646\u0629 \u0635\u0648\u062a\u064a\u0629.',
    },
    Hausa: {
      speed: 0.7,
      sample: 'Barka da zuwa DiraFlow MediaAI. Wannan gwajin murya ne.',
    },
    Yoruba: {
      speed: 0.7,
      sample: '\u1eb8 kaab\u1ecd s\u00ed DiraFlow MediaAI. \u00c8y\u00ed j\u1eb9\u0301 ay\u1eb9\u0300w\u00f2 oh\u00f9n.',
    },
    Igbo: {
      speed: 0.7,
      sample: 'Nn\u1ecd\u1ecd na DiraFlow MediaAI. Nke a b\u1ee5 nnwale olu.',
    },
  }
  const previewVoice = async (voice, customText = '') => {
    if (!voice) {
      return
    }

    if (isVoicePreviewing && previewingVoiceId === voice.id) {
      if (window.__diraflowPreviewAudio) {
        window.__diraflowPreviewAudio.pause()
        window.__diraflowPreviewAudio.currentTime = 0
        window.__diraflowPreviewAudio = null
      }

      setIsVoicePreviewing(false)
      setPreviewingVoiceId(null)
      return
    }

    if (window.__diraflowPreviewAudio) {
      window.__diraflowPreviewAudio.pause()
      window.__diraflowPreviewAudio.currentTime = 0
      window.__diraflowPreviewAudio = null
    }

    try {
      setContentError('')
      setIsVoicePreviewing(true)
      setPreviewingVoiceId(voice.id)

      const languageSettings =
        previewLanguageSettings[previewLanguage] ||
        previewLanguageSettings['UK English']

      const previewText = customText.trim() || languageSettings.sample
      const token =
        localStorage.getItem('accessToken') ||
        localStorage.getItem('token') ||
        localStorage.getItem('diraflow_token')

      const organizationId = localStorage.getItem('organizationId') || ''
      const workspaceId = localStorage.getItem('workspaceId') || ''

      if (!token) {
        throw new Error(
          'Your session has expired. Please sign in again.'
        )
      }

      const response = await fetch(
        `${API_BASE_URL}/api/voices/preview`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
    ...(organizationId ? { 'x-organization-id': organizationId } : {}),
    ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}),
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            text: previewText,
            voiceId: voice.elevenLabsVoiceId || voice.voiceId,
            modelId: 'eleven_multilingual_v2',
            speed: Number(previewSpeed),
          }),
        }
      )

      if (!response.ok) {
        let message =
          'Unable to generate the voice preview.'

        try {
          const errorData = await response.json()

          if (errorData?.message) {
            message = errorData.message
          }
        } catch {
          // Keep the default error message.
        }

        throw new Error(message)
      }

      const audioBlob = await response.blob()
      const audioUrl = URL.createObjectURL(audioBlob)
      const audio = new Audio(audioUrl)

      window.__diraflowPreviewAudio = audio

      audio.onended = () => {
        if (window.__diraflowPreviewAudio === audio) {
          window.__diraflowPreviewAudio = null
        }

        URL.revokeObjectURL(audioUrl)
        setIsVoicePreviewing(false)
        setPreviewingVoiceId(null)
      }

      audio.onerror = () => {
        if (window.__diraflowPreviewAudio === audio) {
          window.__diraflowPreviewAudio = null
        }

        URL.revokeObjectURL(audioUrl)
        setIsVoicePreviewing(false)
        setPreviewingVoiceId(null)
        setContentError(
          'Unable to play the voice preview. Please try again.'
        )
      }

      await audio.play()
    } catch (error) {
      console.error(
        'ElevenLabs voice preview error:',
        error
      )

      if (window.__diraflowPreviewAudio) {
        window.__diraflowPreviewAudio.pause()
        window.__diraflowPreviewAudio = null
      }

      setIsVoicePreviewing(false)
      setPreviewingVoiceId(null)

      setContentError(
        error.message ||
          'Unable to generate the voice preview. Please try again.'
      )
    }
  }
  const checkApiHealth = async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/api/health`)

      if (!response.ok) {
        throw new Error('API health check failed')
      }

      const data = await response.json()

      if (data.success && data.database === 'connected') {
        setApiStatus('connected')
      } else {
        setApiStatus('degraded')
      }
    } catch (error) {
      console.error('DiraFlow API healthcheck failed:', error)
      setApiStatus('offline')
    }
  }

  const applyUserContext = (user, responseData = {}) => {
    const organizations = (
      user?.organizations ||
      responseData?.organizations ||
      (responseData?.organization ? [responseData.organization] : [])
    ).filter(item => item?.isActive !== false)

    const workspaces = (
      user?.workspaces ||
      responseData?.workspaces ||
      (responseData?.workspace ? [responseData.workspace] : [])
    ).filter(item => item?.isActive !== false)

    const storedOrganizationId = localStorage.getItem('organizationId') || ''
    const selectedOrganization =
      organizations.find(item => item.id === storedOrganizationId) ||
      (organizations.length === 1 ? organizations[0] : null)

    const organizationId = selectedOrganization?.id || ''

    const organizationWorkspaces = workspaces.filter(
      item => !item.organizationId || item.organizationId === organizationId
    )

    const storedWorkspaceId = localStorage.getItem('workspaceId') || ''
    const selectedWorkspace =
      organizationWorkspaces.find(item => item.id === storedWorkspaceId) ||
      (organizationWorkspaces.length === 1 ? organizationWorkspaces[0] : null)

    if (organizationId) {
      localStorage.setItem('organizationId', organizationId)
    } else {
      localStorage.removeItem('organizationId')
    }

    if (selectedWorkspace?.id) {
      localStorage.setItem('workspaceId', selectedWorkspace.id)
    } else {
      localStorage.removeItem('workspaceId')
    }

    setSelectedOrganizationId(organizationId)
    setSelectedWorkspaceId(selectedWorkspace?.id || '')

    return { ...user, organizations, workspaces }
  }
  const handleOrganizationContextChange = (nextOrganizationId) => {
    const organization = (currentUser?.organizations || []).find(
      item => item.id === nextOrganizationId
    )
    if (!organization) return

    const availableWorkspaces = (currentUser?.workspaces || []).filter(
      item => !item.organizationId || item.organizationId === organization.id
    )
    const nextWorkspace =
      availableWorkspaces.length === 1 ? availableWorkspaces[0] : null

    localStorage.setItem('organizationId', organization.id)
    setSelectedOrganizationId(organization.id)

    if (nextWorkspace?.id) {
      localStorage.setItem('workspaceId', nextWorkspace.id)
    } else {
      localStorage.removeItem('workspaceId')
    }

    setSelectedWorkspaceId(nextWorkspace?.id || '')
    setContent([])
    setSelectedContent(null)
    setCurrentUser(previous => previous ? { ...previous } : previous)
  }

  const handleWorkspaceContextChange = (nextWorkspaceId) => {
    const workspace = (currentUser?.workspaces || []).find(
      item =>
        item.id === nextWorkspaceId &&
        (!item.organizationId || item.organizationId === selectedOrganizationId)
    )
    if (!workspace) return

    localStorage.setItem('workspaceId', workspace.id)
    setSelectedWorkspaceId(workspace.id)
    setContent([])
    setSelectedContent(null)
    setCurrentUser(previous => previous ? { ...previous } : previous)
  }

  const restoreSession = async () => {
    const token = getStoredToken()
  const organizationId = localStorage.getItem('organizationId') || ''
  const workspaceId = localStorage.getItem('workspaceId') || ''

    if (!token) {
      setCurrentUser(null)
      setAuthLoading(false)
      return
    }

    try {
      const data = await apiRequest('/api/auth/me')

      if (data?.success && data?.user) {
        setCurrentUser(applyUserContext(data.user, data))
      } else {
        throw new Error('Unable to restore authenticated session.')
      }
    } catch (error) {
      console.warn('Authentication session could not be restored:', error)

      localStorage.removeItem('token')
      localStorage.removeItem('accessToken')
      localStorage.removeItem('diraflow_token')
      localStorage.removeItem('organizationId')
      localStorage.removeItem('workspaceId')

      setCurrentUser(null)
    } finally {
      setAuthLoading(false)
    }
  }

  const handleLogin = async (event) => {
    event.preventDefault()

    setAuthError('')

    const email = loginForm.email.trim()
    const password = loginForm.password

    if (!email || !password) {
      setAuthError('Please enter your email and password.')
      return
    }

    setLoginSubmitting(true)

    try {
      const response = await fetch(
        `${API_BASE_URL}/api/auth/login`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email,
            password,
          }),
        }
      )

      let data = null

      try {
        data = await response.json()
      } catch {
        data = null
      }

      if (!response.ok) {
        throw new Error(
          data?.message ||
            `Login failed with status ${response.status}.`
        )
      }

      if (!data?.token || !data?.user) {
        throw new Error(
          'Login succeeded but no authentication session was returned.'
        )
      }

      localStorage.setItem('token', data.token)

      if (invitationToken) {
        const acceptResponse = await fetch(
          `${API_BASE_URL}/api/organizations/invitations/accept`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${data.token}`,
            },
            body: JSON.stringify({ token: invitationToken }),
          }
        )

        let acceptance = null
        try {
          acceptance = await acceptResponse.json()
        } catch {
          acceptance = null
        }

        if (!acceptResponse.ok || !acceptance?.success) {
          throw new Error(
            acceptance?.message ||
              `Invitation acceptance failed with status ${acceptResponse.status}.`
          )
        }

        if (acceptance.organization?.id) {
          localStorage.setItem('organizationId', acceptance.organization.id)
        }

        if (acceptance.workspace?.id) {
          localStorage.setItem('workspaceId', acceptance.workspace.id)
        } else {
          localStorage.removeItem('workspaceId')
        }

        let refreshedUser = null
        try {
          const meResponse = await fetch(`${API_BASE_URL}/api/auth/me`, {
            headers: {
              Authorization: `Bearer ${data.token}`,
              ...(acceptance.organization?.id
                ? { 'x-organization-id': acceptance.organization.id }
                : {}),
              ...(acceptance.workspace?.id
                ? { 'x-workspace-id': acceptance.workspace.id }
                : {}),
            },
          })
          const meData = await meResponse.json()
          if (meResponse.ok && meData?.success && meData?.user) {
            refreshedUser = meData
          }
        } catch (refreshError) {
          console.warn('Could not refresh the accepted organisation context:', refreshError)
        }

        setCurrentUser(
          applyUserContext(
            refreshedUser?.user || data.user,
            refreshedUser || data
          )
        )
        setInvitationStatus('accepted')
        window.history.replaceState(null, '', '/')
      } else {
        setCurrentUser(applyUserContext(data.user, data))
      }

      setLoginForm({
        email: '',
        password: '',
      })

      setAuthError('')
      setActivePage('Dashboard')
    } catch (error) {
      console.error('Login error:', error)

      setAuthError(
        error.message ||
          'Unable to sign in. Please check your credentials.'
      )

      localStorage.removeItem('token')
      localStorage.removeItem('accessToken')
      localStorage.removeItem('diraflow_token')
      localStorage.removeItem('organizationId')
      localStorage.removeItem('workspaceId')

      setCurrentUser(null)
    } finally {
      setLoginSubmitting(false)
    }
  }

  const handleRegister = async (event) => {
    event.preventDefault()
    setAuthError('')

    const firstName = signupForm.firstName.trim()
    const lastName = signupForm.lastName.trim()
    const email = signupForm.email.trim().toLowerCase()
    const password = signupForm.password
    const confirmPassword = signupForm.confirmPassword

    if (!firstName || !lastName || !email || !password || !confirmPassword) {
      setAuthError('Please complete all fields.')
      return
    }

    if (password.length < 8) {
      setAuthError('Password must be at least 8 characters.')
      return
    }

    if (password !== confirmPassword) {
      setAuthError('The passwords do not match.')
      return
    }

    setRegistrationSubmitting(true)

    try {
      const response = await fetch(`${API_BASE_URL}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ firstName, lastName, email, password }),
      })

      let data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }

      if (!response.ok) {
        throw new Error(data?.message || `Registration failed (${response.status}).`)
      }

      if (!data?.token || !data?.user) {
        throw new Error('Registration succeeded, but no login session was returned.')
      }

      localStorage.setItem('token', data.token)
      setCurrentUser(applyUserContext(data.user, data))
      setActivePage('Dashboard')
      setAuthError('')
      setShowLanding(false)
      setAuthMode('login')
      setSignupForm({
        firstName: '',
        lastName: '',
        email: '',
        password: '',
        confirmPassword: '',
      })
    } catch (error) {
      console.error('Registration error:', error)
      setAuthError(error.message || 'Unable to create your account. Please try again.')
    } finally {
      setRegistrationSubmitting(false)
    }
  }
  const handleLogout = () => {
    localStorage.removeItem('token')
    localStorage.removeItem('accessToken')
    localStorage.removeItem('diraflow_token')
    localStorage.removeItem('organizationId')
    localStorage.removeItem('workspaceId')

    setCurrentUser(null)
    setShowLanding(true)
    setContent([])
    setSelectedContent(null)
    setDistributionPlans([])
    setDistributionPlansError('')
    setDistributionError('')
    setDistributionFeedback('')
    setActivePage('Dashboard')
    setContentError('')
    setFormMessage('')
    setFormError('')
  }


  const loadContent = async () => {
    setContentLoading(true)
    setContentError('')

    try {
      const data = await apiRequest('/api/content')
    setContent(data?.data || [])
    setContentError('')
    } catch (error) {
      console.error('Content loading error:', error)

      setContentError(
        error.message ||
          'Unable to load content. Sign in and try again.'
      )
    } finally {
      setContentLoading(false)
    }
  }

  async function loadDistributionPlans() {
    setDistributionPlansLoading(true)
    setDistributionPlansError('')

    try {
      const response = await apiRequest('/api/distribution')

      if (!response?.success || !Array.isArray(response?.data)) {
        throw new Error('The Distribution Agent returned an unexpected response.')
      }

      setDistributionPlans(response.data)
    } catch (error) {
      setDistributionPlansError(
        error.message || 'Unable to load distribution plans.'
      )
    } finally {
      setDistributionPlansLoading(false)
    }
  }

  async function cancelDistributionPlan(planId) {
    if (!planId || distributionCancellingId) return

    setDistributionCancellingId(planId)
    setDistributionPlansError('')
    setDistributionFeedback('')

    try {
      const response = await apiRequest(
        `/api/distribution/${encodeURIComponent(planId)}/cancel`,
        { method: 'POST' }
      )

      if (!response?.success) {
        throw new Error(response?.message || 'Unable to cancel this plan.')
      }

      setDistributionFeedback(response.message || 'Distribution plan cancelled.')
      await loadDistributionPlans()
    } catch (error) {
      setDistributionPlansError(
        error.message || 'Unable to cancel this plan. Please try again.'
      )
    } finally {
      setDistributionCancellingId('')
    }
  }
  async function loadVoiceUsage() {
    setVoiceUsageLoading(true)
    setVoiceUsageError('')

    try {
      const data = await apiRequest('/api/voices/usage')

      if (!data?.success) {
        throw new Error('The usage service returned an unexpected response.')
      }

      setVoiceUsage(data)
    } catch (error) {
      setVoiceUsageError(error.message || 'Unable to load usage information.')
    } finally {
      setVoiceUsageLoading(false)
    }
  }
  async function loadCreditLedger() {
    setCreditLedgerLoading(true)
    setCreditLedgerError('')
    try {
      const data = await apiRequest('/api/voices/credits')
      if (!data?.success || !data?.credits) {
        throw new Error('The credit service returned an unexpected response.')
      }
      setCreditLedger(data)
    } catch (error) {
      setCreditLedgerError(error.message || 'Unable to load credit information.')
    } finally {
      setCreditLedgerLoading(false)
    }
  }

  async function loadPlatformOverview() {
    setPlatformOverviewLoading(true)
    setPlatformOverviewError('')

    try {
      const data = await apiRequest('/api/platform/overview')
      if (!data?.success || !data?.overview) {
        throw new Error('The platform overview returned an unexpected response.')
      }
      setPlatformOverview(data.overview)
    } catch (error) {
      setPlatformOverviewError(error.message || 'Unable to load platform overview.')
    } finally {
      setPlatformOverviewLoading(false)
    }
  }
  useEffect(() => {
    if (currentUser && activePage === 'Usage & Allowance') {
      loadVoiceUsage()
      loadCreditLedger()
    }
  }, [currentUser, activePage])
   useEffect(() => {
    if (
      activePage !== 'Platform Administration' ||
      currentUser?.isPlatformAdmin !== true
    ) return

    loadPlatformOverview()
  }, [currentUser, activePage])
  useEffect(() => {
    if (activePage !== 'Organisation Management') return

    if (!currentUser || !selectedOrganizationId || !canManageSelectedOrganization) {
      setOrganizationInvitationRoles([])
      setOrganizationInvitations([])
      setOrganizationInvitationsError('')
      setOrganizationEmailAccounts([])
      setOrganizationEmailError('')
      return
    }

    let cancelled = false

    async function loadOrganizationManagement() {
      setOrganizationInvitationsLoading(true)
      setOrganizationInvitationsError('')
      setOrganizationEmailLoading(true)
      setOrganizationEmailError('')

      try {
        const [rolesResult, invitationsResult, emailResult] =
          await Promise.allSettled([
            apiRequest('/api/organizations/roles'),
            apiRequest('/api/organizations/invitations'),
            canManageOrganizationEmail
              ? apiRequest('/api/signing/email-accounts')
              : Promise.resolve({ accounts: [] }),
          ])

        if (cancelled) return

        const invitationErrors = []

        if (rolesResult.status === 'fulfilled') {
          const roles = Array.isArray(rolesResult.value?.roles)
            ? rolesResult.value.roles
            : []
          setOrganizationInvitationRoles(roles)
          setOrganizationInvitationRoleId(roles[0]?.id || '')
        } else {
          setOrganizationInvitationRoles([])
          invitationErrors.push(
            `Organisation roles: ${rolesResult.reason?.message || 'Could not load roles.'}`
          )
        }

        if (invitationsResult.status === 'fulfilled') {
          const invitations = Array.isArray(invitationsResult.value?.invitations)
            ? invitationsResult.value.invitations
            : []
          setOrganizationInvitations(invitations)
        } else {
          setOrganizationInvitations([])
          invitationErrors.push(
            `Invitation history: ${invitationsResult.reason?.message || 'Could not load invitations.'}`
          )
        }

        setOrganizationInvitationsError(invitationErrors.join(' '))

        if (emailResult.status === 'fulfilled') {
          setOrganizationEmailAccounts(
            Array.isArray(emailResult.value?.accounts)
              ? emailResult.value.accounts
              : []
          )
          setOrganizationEmailError('')
        } else {
          setOrganizationEmailAccounts([])
          setOrganizationEmailError(
            emailResult.reason?.message || 'Organisation email accounts could not be loaded.'
          )
        }
      } catch (error) {
        if (!cancelled) {
          setOrganizationInvitationsError(
            error.message || 'Organisation management data could not be loaded.'
          )
        }
      } finally {
        if (!cancelled) {
          setOrganizationInvitationsLoading(false)
          setOrganizationEmailLoading(false)
        }
      }
    }

    loadOrganizationManagement()

    return () => {
      cancelled = true
    }
  }, [
    activePage,
    currentUser,
    selectedOrganizationId,
    canManageSelectedOrganization,
    canManageOrganizationEmail,
  ])
  useEffect(() => {
    checkApiHealth()
    restoreSession()
  }, [])

  useEffect(() => {
    const hasOrganizationContext = Boolean(localStorage.getItem('organizationId'))
    const hasWorkspaceContext = Boolean(localStorage.getItem('workspaceId'))

    if (currentUser && hasOrganizationContext && hasWorkspaceContext) {
      loadContent()
    } else {
      setContent([])
    }
  }, [currentUser])

  useEffect(() => {
    let active = true
    const contentId = productionStatusContentId

    if (!currentUser || !contentId) {
      return () => {
        active = false
      }
    }

    apiRequest(`/api/video/content/${encodeURIComponent(contentId)}/production`)
      .then((payload) => {
        if (active) setProductionStatus(payload?.production || null, contentId)
      })
      .catch((error) => {
        if (active) {
          setProductionStatus(null, contentId)
          setContentError(error.message || 'Could not load production status.')
        }
      })
      .finally(() => {
        if (active) setProductionStatusLoadedForContentId(contentId)
      })

    return () => {
      active = false
    }
  }, [productionStatusContentId, currentUser])

  useEffect(() => {
    let active = true
    let timer
    const jobId = productionStatus?.job?.id
    const contentId = productionStatusContentId
    const terminalStatuses = ['COMPLETED', 'FAILED', 'CANCELLED']

    if (!jobId || !contentId || terminalStatuses.includes(productionStatus.job.status)) {
      return () => {
        active = false
      }
    }

    const controller = new AbortController()
    const startedAt = Date.now()
    const refreshStatus = async () => {
      if (!active) return
      if (Date.now() - startedAt >= 30 * 60 * 1000) {
        setProductionStatus((current) =>
          current?.job?.id === jobId
            ? { ...current, monitoringStopped: true }
            : current,
          contentId
        )
        return
      }

      try {
        const token = getStoredToken()
        const organizationId = localStorage.getItem('organizationId') || ''
        const workspaceId = localStorage.getItem('workspaceId') || ''
        const headers = {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(organizationId ? { 'x-organization-id': organizationId } : {}),
          ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}),
        }
        const { response, payload } = await fetchJsonWithTimeout(
          `${API_BASE_URL}/api/video/content/${encodeURIComponent(contentId)}/production`,
          { headers, signal: controller.signal },
          { timeoutMs: 15_000 }
        )
        if (!response.ok || !payload?.success || !payload.production) {
          throw new Error(payload?.error ||
        payload?.message || 'Could not refresh production status.')
        }
        if (active) setProductionStatus(payload.production, contentId)
      } catch (error) {
        if (active) setContentError(error.message || 'Could not refresh production status.')
      }

      if (active) timer = window.setTimeout(refreshStatus, 5000)
    }

    timer = window.setTimeout(refreshStatus, 5000)
    return () => {
      active = false
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [productionStatusContentId, productionStatus?.job?.id, productionStatus?.job?.status])

  useEffect(() => {
    let active = true
    let timer
    const jobId = productionStatus?.job?.id
    const terminalStatuses = ['COMPLETED', 'FAILED', 'CANCELLED']

    if (!jobId || productionStatus?.monitoringStopped) {
      return () => {
        active = false
      }
    }

    const refreshJobDetail = async () => {
      try {
        const payload = await apiRequest(`/api/video/jobs/${encodeURIComponent(jobId)}`)
        if (!payload?.job || payload.job.id !== jobId) {
          throw new Error('The render-job endpoint returned an unexpected response.')
        }
        if (active) {
          setProductionJobDetailRecord({ jobId, job: payload.job })
          setProductionJobDetailErrorRecord(null)
        }
      } catch (error) {
        if (active) {
          setProductionJobDetailErrorRecord({
            jobId,
            message: error.message || 'Could not load segment progress.',
          })
        }
      }

      if (
        active &&
        !productionStatus?.monitoringStopped &&
        !terminalStatuses.includes(productionStatus?.job?.status)
      ) {
        timer = window.setTimeout(refreshJobDetail, 5000)
      }
    }

    refreshJobDetail()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [
    productionStatus?.job?.id,
    productionStatus?.job?.status,
    productionStatus?.monitoringStopped,
  ])

  // Load persisted distribution plans only for authenticated users.
  useEffect(() => {
    if (currentUser && activePage === 'Distribution Agent') {
      loadDistributionPlans()
    }
  }, [currentUser, activePage])

  useEffect(() => {
    if (currentUser && activePage === 'Create') {
      loadVideoProjects()
      loadApprovedCommercialAssets()
      loadMediaAssets()
    }
  }, [currentUser, activePage, loadApprovedCommercialAssets, loadMediaAssets])
  // Reload the library whenever an authenticated user opens Media.
  useEffect(() => {
    if (currentUser && activePage === 'Media') {
      loadMediaAssets()
    }
  }, [currentUser, activePage, loadMediaAssets])

  // Restore the saved Theatre selection after authentication on a full refresh.
  useEffect(() => {
    if (!currentUser || mediaRestoreAttempted) return

    setMediaRestoreAttempted(true)

    // Restore Theatre after refresh only for an active video-watching session.
    if (sessionStorage.getItem('diraflow_studio_theatre_watching_video') !== '1') {
      return
    }

    const savedExternalVideoUrl = localStorage.getItem('diraflow_studio_theatre_external_video')

    if (savedExternalVideoUrl) {
      const videoId = getYouTubeVideoId(savedExternalVideoUrl)

      if (videoId) {
        localStorage.removeItem('diraflow_studio_theatre_asset_id')
        setMediaPreview({
          id: `external-youtube-${videoId}`,
          originalFilename: `YouTube video (${videoId})`,
          mimeType: 'video/youtube',
          url: `https://www.youtube-nocookie.com/embed/${videoId}`,
          externalUrl: savedExternalVideoUrl,
          external: true,
          objectUrl: false,
        })
        setActivePage('Studio Theatre')
        return
      }

      localStorage.removeItem('diraflow_studio_theatre_external_video')
      setMediaError('The saved YouTube URL is invalid. Open Media Library to enter a valid link.')
      return
    }

    const savedAssetId = localStorage.getItem('diraflow_studio_theatre_asset_id')
    if (!savedAssetId) return

    setActivePage('Media')

    async function restoreTheatreAsset() {
      try {
        const payload = await apiRequest('/api/assets/')
        const assets = Array.isArray(payload?.assets) ? payload.assets : []
        mediaAssetsRef.current = assets
        setMediaAssets(assets)

        const asset = assets.find((item) => item.id === savedAssetId)
        if (!asset) {
          setMediaError(
            'The saved Theatre selection was not found in the accessible media library. Your stored files have not been deleted by this action.'
          )
          return
        }

        await handleMediaPreview(asset)
      } catch (error) {
        setMediaError(
          error.message || 'Unable to restore the saved Theatre selection.'
        )
      }
    }

    restoreTheatreAsset()
  }, [currentUser, mediaRestoreAttempted])

  const statistics = useMemo(() => {
    return {
      total: content.length,
      drafts: content.filter(
        (item) => item.status === 'DRAFT'
      ).length,
      inReview: content.filter(
        (item) => item.status === 'IN_REVIEW'
      ).length,
      approved: content.filter(
        (item) => item.status === 'APPROVED'
      ).length,
      published: content.filter(
        (item) => item.status === 'PUBLISHED'
      ).length,
    }
  }, [content])

  const filteredContent = useMemo(() => {
    const normalizedSearch = searchTerm
      .trim()
      .toLowerCase()

    return content.filter((item) => {
      const matchesSearch =
        !normalizedSearch ||
        item.title?.toLowerCase().includes(normalizedSearch) ||
        item.description
          ?.toLowerCase()
          .includes(normalizedSearch) ||
        item.createdBy?.firstName
          ?.toLowerCase()
          .includes(normalizedSearch) ||
        item.createdBy?.lastName
          ?.toLowerCase()
          .includes(normalizedSearch)

      const matchesStatus =
        statusFilter === 'ALL' ||
        item.status === statusFilter

      const matchesType =
        typeFilter === 'ALL' ||
        item.type === typeFilter

      return (
        matchesSearch &&
        matchesStatus &&
        matchesType
      )
    })
  }, [
    content,
    searchTerm,
    statusFilter,
    typeFilter,
  ])

  const resetCreateForm = () => {
    invalidateDocumentOperation()
    formRevisionRef.current += 1
    setCreateDraftId('')
    setCreateProductionContentId('')
    setCreateVisualAssetIds([])
    setCreateRecordedVoiceAssetId('')
    setRecordedVoiceInspection(null)
    setRecordedVoiceInspectionLoading(false)
    commercialAssetIdsRef.current = []
    setCommercialAssetIds([])
    setSelectedCommercialAssets([])
    setCommercialAssetsError('')
    setAdvertisementApprovalContentId('')
    setForm({
      title: '',
      description: '',
      type: 'SCRIPT',
      body: '',
    })

    setFormMessage('')
    setFormError('')
    setContentError('')
    setMediaError('')
    setMediaFeedback('')
    setSelectedScriptDocumentFile(null)
    setScriptDocumentUploaded(false)
    setScriptDocumentTitle('')
    setScriptDocumentDescription('')
    setScriptUploadLoading(false)
    setScriptUploadProgress(null)
    setScriptUploadStage(-1)
    setPendingExtractedScript(null)
    setScriptLibraryItemId(null)
    setScriptExtractedVersionId(null)
    setProcessingMediaAssetId(null)
    setScriptUploadError('')
    setScriptUploadMessage('')
    const createInput = document.getElementById('create-script-document-file')
    if (createInput) createInput.value = ''
    const studioInput = document.getElementById('script-document-file')
    if (studioInput) studioInput.value = ''
  }

  const saveCurrentCreateDraft = async () => {
    const values = {
      title: form.title.trim(),
      description: form.description.trim() || null,
      type: form.type,
      body: form.body || null,
    }

    if (!values.title) {
      throw new Error('Enter a title before saving this draft.')
    }

    const updating = Boolean(createDraftId)
    const payload = await apiRequest(
      updating
        ? `/api/content/${encodeURIComponent(createDraftId)}`
        : '/api/content',
      {
        method: updating ? 'PUT' : 'POST',
        body: JSON.stringify(values),
      }
    )
    const saved = payload?.data
    if (!payload?.success || !saved?.id) {
      throw new Error('The server did not confirm that the draft was saved.')
    }

    setCreateDraftId(saved.id)
    const attachmentPayload = await apiRequest(
      `/api/content/${encodeURIComponent(saved.id)}/media-attachments`,
      {
        method: 'PUT',
        body: JSON.stringify({
          visualAssetIds: createVisualAssetIds,
          recordedVoiceAssetId: createRecordedVoiceAssetId || null,
          advertisementAssetIds: commercialAssetIds,
        }),
      }
    )
    if (!attachmentPayload?.success || !attachmentPayload?.data?.id) {
      throw new Error('The draft was saved, but its media attachments were not confirmed.')
    }

    const savedWithAttachments = attachmentPayload.data
    setContent((current) => {
      const existing = current.find((item) => item.id === savedWithAttachments.id)
      const updated = {
        ...(existing || {}),
        ...savedWithAttachments,
        mediaAssets: savedWithAttachments.mediaAssets ?? existing?.mediaAssets ?? [],
      }
      return existing
        ? current.map((item) => (item.id === savedWithAttachments.id ? updated : item))
        : [updated, ...current]
    })
    return savedWithAttachments
  }

  const handleCreateContent = async (event) => {
    event.preventDefault()

    setFormSaving(true)
    setFormMessage('')
    setFormError('')

    try {
      await saveCurrentCreateDraft()
      setFormMessage('Draft saved. You can continue editing and configure production below.')
    } catch (error) {
      console.error('Create content error:', error)

      setFormError(
        error.message ||
          'Unable to create content.'
      )
    } finally {
      setFormSaving(false)
    }
  }

  const inspectRecordedVoiceAsset = async (assetId) => {
    setCreateRecordedVoiceAssetId(assetId)
    setRecordedVoiceInspection(null)
    if (!assetId) return

    setRecordedVoiceInspectionLoading(true)
    setFormError('')
    try {
      const payload = await apiRequest(
        `/api/assets/${encodeURIComponent(assetId)}/inspect-recorded-voice`,
        { method: 'POST' }
      )
      if (!payload?.success || payload.asset?.id !== assetId) {
        throw new Error('The selected recording could not be verified.')
      }
      setRecordedVoiceInspection(payload.asset)
    } catch (error) {
      setFormError(error.message || 'The selected recording could not be verified.')
    } finally {
      setRecordedVoiceInspectionLoading(false)
    }
  }

  const uploadCreateMediaAsset = async (file, role, contentId = null) => {
    const allowedTypes = role === 'visual'
      ? visualAssetMimeTypes
      : role === 'recorded-voice'
        ? new Set(['audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg'])
        : new Set(['video/mp4', 'video/webm'])
    if (!allowedTypes.has(file.type)) {
      throw new Error(role === 'visual'
        ? 'Choose a JPEG, PNG, WebP, GIF, MP4 or WebM visual asset.'
        : role === 'recorded-voice'
          ? 'Choose an MP3, M4A, WAV or OGG recorded voice file.'
          : 'Choose an MP4 or WebM advertisement video.')
    }
    if (file.size < 1 || file.size > 100 * 1024 * 1024) {
      throw new Error('Choose a non-empty file no larger than 100 MB.')
    }

    setVisualAssetUploading(true)
    setFormError('')
    setFormMessage('')
    try {
      const request = await apiRequest('/api/assets/upload-url', {
        method: 'POST',
        body: JSON.stringify({
          originalFilename: file.name,
          mimeType: file.type,
          sizeBytes: file.size,
          ...(contentId ? { contentId } : {}),
        }),
      })
      if (!request?.success || !request.asset?.id) {
        throw new Error('The server did not return a valid upload request.')
      }

      if (request.uploadMode === 'local') {
        const formData = new FormData()
        formData.append('file', file)
        const token = getStoredToken()
        const organizationId = localStorage.getItem('organizationId') || ''
        const workspaceId = localStorage.getItem('workspaceId') || ''
        const response = await fetch(
          `${API_BASE_URL}/api/assets/${encodeURIComponent(request.asset.id)}/local-upload`,
          {
            method: 'POST',
            headers: {
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
              ...(organizationId ? { 'x-organization-id': organizationId } : {}),
              ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}),
            },
            body: formData,
          }
        )
        const payload = await response.json().catch(() => null)
        if (!response.ok || !payload?.success) {
          throw new Error(payload?.error ||
        payload?.message || `File upload failed (${response.status}).`)
        }
      } else {
        if (!request.uploadUrl) {
          throw new Error('The server did not return a storage upload URL.')
        }
        const response = await fetch(request.uploadUrl, {
          method: 'PUT',
          headers: request.requiredHeaders || { 'Content-Type': file.type },
          body: file,
        })
        if (!response.ok) throw new Error(`Storage upload failed (${response.status}).`)
        const completed = await apiRequest(
          `/api/assets/${encodeURIComponent(request.asset.id)}/complete`,
          { method: 'POST' }
        )
        if (!completed?.success) {
          throw new Error('The uploaded file could not be verified by the server.')
        }
      }

      const refreshedAssets = await loadMediaAssets()
      const uploadedAsset = refreshedAssets?.find((asset) => asset.id === request.asset.id)
      if (!uploadedAsset || uploadedAsset.status !== 'AVAILABLE') {
        throw new Error('The uploaded asset was not confirmed as available in the Media Library.')
      }

      if (role === 'visual') {
        setCreateVisualAssetIds((current) =>
          current.includes(uploadedAsset.id) ? current : [...current, uploadedAsset.id]
        )
      } else if (role === 'recorded-voice') {
        await inspectRecordedVoiceAsset(uploadedAsset.id)
      } else {
        setFormMessage(
          `Uploaded ${file.name}. It is not approved as an advertisement yet; explicitly mark it as an advertisement after verifying the file.`
        )
      }
      return uploadedAsset
    } catch (error) {
      await loadMediaAssets({ preserveError: true })
      throw error
    } finally {
      setVisualAssetUploading(false)
    }
  }

  const handleCreateVisualAssetUpload = async (event) => {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      await uploadCreateMediaAsset(file, 'visual')
    } catch (error) {
      setFormError(error.message || 'The visual asset could not be uploaded.')
    } finally {
      event.target.value = ''
    }
  }

  const handleCreateRecordedVoiceUpload = async (event) => {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      await uploadCreateMediaAsset(file, 'recorded-voice')
    } catch (error) {
      setFormError(error.message || 'The recorded voice could not be uploaded.')
    } finally {
      event.target.value = ''
    }
  }

  const handleCreateAdvertisementUpload = async (event) => {
    const file = event.target.files?.[0]
    if (!file) return
    if (!advertisementApprovalContentId) {
      setFormError('Choose an approved video content item to associate with this advertisement upload.')
      event.target.value = ''
      return
    }
    try {
      const uploadedAsset = await uploadCreateMediaAsset(
        file,
        'advertisement',
        advertisementApprovalContentId
      )
      setVideoAssociationCandidate(uploadedAsset)
      setVideoAssociationSearch(uploadedAsset.originalFilename || '')
    } catch (error) {
      setFormError(error.message || 'The advertisement video could not be uploaded.')
    } finally {
      event.target.value = ''
    }
  }

  const addCommercialAsset = async (asset) => {
    if (!asset?.id || commercialAssetIdsRef.current.includes(asset.id)) return
    await handleCommercialAssetSelectionChange([
      ...commercialAssetIdsRef.current,
      asset.id,
    ])
  }

  const renderCommercialAssetPicker = () => (
    <div className="commercial-library-picker">
      <button
        type="button"
        className="secondary-button"
        aria-expanded={commercialPickerOpen}
        onClick={() => setCommercialPickerOpen((open) => !open)}
      >
        {commercialPickerOpen
          ? 'Close Media Library selector'
          : 'Select from Media Library'}
      </button>
      {commercialPickerOpen && (
        <div className="commercial-library-panel">
          <form
            className="commercial-library-search"
            onSubmit={handleCommercialLibrarySearch}
          >
            <label>
              <span>Search approved advertisements</span>
              <input
                type="search"
                value={commercialLibrarySearch}
                onChange={(event) =>
                  setCommercialLibrarySearch(event.target.value)
                }
                placeholder="Search by filename or title"
                aria-label="Search approved advertisements by filename or title"
              />
            </label>
            <button type="submit" className="secondary-button">
              Search
            </button>
            {commercialLibrarySearch && (
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setCommercialLibrarySearch('')
                  loadApprovedCommercialAssets()
                }}
              >
                Clear
              </button>
            )}
          </form>
          {commercialLibraryLoading && (
            <p role="status">Searching approved advertisement videos…</p>
          )}
          {commercialLibraryError && (
            <p className="script-upload-error" role="alert">
              {commercialLibraryError}
            </p>
          )}
          {!commercialLibraryLoading &&
            !commercialLibraryError &&
            approvedCommercialAssets.length === 0 && (
              <p className="commercial-library-empty">
                No eligible advertisements found. Upload a video, associate it
                with approved video content, then explicitly mark it as an
                advertisement.
              </p>
            )}
          {approvedCommercialAssets.length > 0 && (
            <div className="commercial-library-results" role="list">
              {approvedCommercialAssets.map((asset) => {
                const selected = commercialAssetIds.includes(asset.id)
                return (
                  <article className="commercial-library-result" key={asset.id}>
                    <div>
                      <strong>{asset.contentTitle || asset.originalFilename}</strong>
                      <span>{asset.originalFilename}</span>
                      <small>
                        {asset.mimeType} · Available · Approved advertisement
                      </small>
                    </div>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={selected || commercialAssetsLoading}
                      onClick={() => addCommercialAsset(asset)}
                    >
                      {selected ? 'Selected' : 'Add'}
                    </button>
                  </article>
                )
              })}
            </div>
          )}
          {commercialLibraryHasMore && commercialLibraryNextOffset !== null && (
            <button
              type="button"
              className="secondary-button"
              disabled={commercialLibraryLoading}
              onClick={() =>
                loadApprovedCommercialAssets({
                  search: commercialLibrarySearch,
                  offset: commercialLibraryNextOffset,
                  append: true,
                })
              }
            >
              {commercialLibraryLoading ? 'Loading…' : 'Load more results'}
            </button>
          )}
        </div>
      )}
      {selectedCommercialAssets.length === 0 &&
        commercialAssetIds.length === 0 && (
          <p className="commercial-library-empty">
            No advertisements selected. The programme will render without
            commercial breaks.
          </p>
        )}
      {commercialAssetsLoading && (
        <p role="status">Verifying selected advertisement files…</p>
      )}
      {commercialAssetsError && (
        <p className="script-upload-error" role="alert">
          {commercialAssetsError}
        </p>
      )}
      {selectedCommercialAssets.map((asset) => (
        <article className="create-selected-asset" key={asset.id}>
          <strong>{asset.contentTitle || asset.originalFilename}</strong>
          <p>
            {asset.originalFilename} · {asset.mimeType} · Available · Approved
            advertisement
          </p>
          <p>Actual duration: {formatRuntime(asset.durationSeconds)}</p>
          <MediaAssetPreview asset={asset} />
          <button
            type="button"
            className="secondary-button"
            onClick={() =>
              handleCommercialAssetSelectionChange(
                commercialAssetIds.filter((id) => id !== asset.id)
              )
            }
          >
            Remove from draft
          </button>
        </article>
      ))}
    </div>
  )

  const submitContentToProduction = async (
    contentId,
    title,
    { confirmed = false } = {}
  ) => {
    if (productionSubmissionRef.current === contentId) return null
    const durationMinutes = Number(programmeDurationMinutes)
    const programmeSeconds = durationMinutes * 60
    if (
      !Number.isInteger(programmeSeconds) ||
      programmeSeconds < 60 ||
      programmeSeconds > 45 * 60
    ) {
      throw new Error('Programme duration must be between 1 and 45 minutes.')
    }

    if (
      commercialAssetIds.length > 0 &&
      (
        commercialAssetsLoading ||
        commercialAssetsError ||
        selectedCommercialAssets.length !== commercialAssetIds.length
      )
    ) {
      throw new Error(
        commercialAssetsError ||
          'Wait for every selected advertisement video to be verified.'
      )
    }

    const commercialRuntimeSeconds = selectedCommercialAssets.reduce(
      (total, asset) => total + asset.durationSeconds,
      0
    )
    const estimatedFinalRuntimeSeconds =
      programmeSeconds + commercialRuntimeSeconds

    if (estimatedFinalRuntimeSeconds > 60 * 60) {
      throw new Error('The final runtime, including advertisements, cannot exceed 60 minutes.')
    }

    const commercialPolicy = getMacusCommercialPolicy(
      programmeSeconds,
      commercialAssetIds.length,
      commercialRuntimeSeconds
    )
    if (!commercialPolicy.valid) {
      throw new Error(commercialPolicy.message)
    }
    if (!confirmed) {
      const accepted = window.confirm(
        `Approve "${title || 'this approved content'}" for Production? Programme content: ${formatRuntime(programmeSeconds)}; narration source: ${createRecordedVoiceAssetId ? 'recorded voice' : `Murivo (${murivoLanguage}, ${Number(murivoSpeed).toFixed(2)}x)`}; selected advertisements: ${formatRuntime(commercialRuntimeSeconds)}; estimated final runtime: ${formatRuntime(estimatedFinalRuntimeSeconds)}.`
      )
      if (!accepted) return null
    }

    productionSubmissionRef.current = contentId
    setProductionSubmittingContentId(contentId)
    setContentError('')
    try {
      const result = await apiRequest(
        `/api/video/content/${encodeURIComponent(contentId)}/production`,
        {
          method: 'POST',
          body: JSON.stringify({
            settings: {
              programmeDurationSeconds: programmeSeconds,
              fps: 30,
              resolution: productionResolution,
              language: murivoLanguage,
              speaker: Number(murivoSpeaker),
              speechSpeed: Number(murivoSpeed),
              commercialAssetIds,
            },
          }),
        }
      )
      if (!result?.success || !result?.production?.job?.id) {
        throw new Error('Production handoff was not confirmed by the server.')
      }
      setProductionStatus(result.production, contentId)
      setProductionStatusLoadedForContentId(contentId)
      return result.production
    } finally {
      productionSubmissionRef.current = null
      setProductionSubmittingContentId(null)
    }
  }

  const performContentAction = async (
    contentId,
    action
  ) => {
    if (action === 'approve-production') {
      const title =
        selectedContent?.id === contentId
          ? selectedContent.title
          : content.find((item) => item.id === contentId)?.title
      try {
        return await submitContentToProduction(contentId, title)
      } catch (error) {
        setContentError(error.message || 'Could not approve this content for Production.')
        return null
      }
    }

    try {
      setContentError('')

      const data = await apiRequest(
        `/api/content/${contentId}/${action}`,
        {
          method: 'POST',
        }
      )

      const updated = data?.data

      if (updated) {
        setContent((current) =>
          current.map((item) =>
            item.id === updated.id
              ? updated
              : item
          )
        )

        setSelectedContent(updated)
      }
    } catch (error) {
      console.error(
        `${action} content error:`,
        error
      )

      setContentError(
        error.message ||
          `Unable to ${action} content.`
      )
    }
  }

  const handleSendCreateContentToProduction = async () => {
    setFormMessage('')
    setFormError('')

    if (!form.title.trim()) {
      setFormError('Enter a title before sending this script to Production.')
      return
    }
    if (form.type !== 'SCRIPT' || !form.body.trim()) {
      setFormError('Choose or enter a script before sending it to Production.')
      return
    }

    const programmeSeconds = Number(programmeDurationMinutes) * 60
    if (
      !Number.isInteger(programmeSeconds) ||
      programmeSeconds < 60 ||
      programmeSeconds > 45 * 60
    ) {
      setFormError('Programme duration must be between 1 and 45 minutes.')
      return
    }
    if (
      murivoSpeaker === '' ||
      !Number.isInteger(Number(murivoSpeaker)) ||
      Number(murivoSpeaker) < 0 ||
      !Number.isFinite(Number(murivoSpeed)) ||
      Number(murivoSpeed) <= 0 ||
      Number(murivoSpeed) > 2
    ) {
      setFormError('Enter a non-negative whole speaker ID and a speech speed above 0 and no greater than 2.')
      return
    }
    if (
      commercialAssetIds.length > 0 &&
      (
        commercialAssetsLoading ||
        commercialAssetsError ||
        selectedCommercialAssets.length !== commercialAssetIds.length
      )
    ) {
      setFormError(
        commercialAssetsError ||
          'Wait for every selected advertisement video to be verified.'
      )
      return
    }
    if (
      createRecordedVoiceAssetId &&
      (
        !recordedVoiceInspection ||
        recordedVoiceInspection.id !== createRecordedVoiceAssetId ||
        !Number.isSafeInteger(recordedVoiceInspection.durationFrames) ||
        Math.abs(
          recordedVoiceInspection.durationFrames - programmeSeconds * 30
        ) > 1
      )
    ) {
      setFormError(
        'Verify the recorded narration and ensure its actual duration matches the programme duration within one video frame.'
      )
      return
    }

    const commercialRuntimeSeconds = selectedCommercialAssets.reduce(
      (total, asset) => total + asset.durationSeconds,
      0
    )
    const estimatedFinalRuntimeSeconds =
      programmeSeconds + commercialRuntimeSeconds
    const commercialPolicy = getMacusCommercialPolicy(
      programmeSeconds,
      commercialAssetIds.length,
      commercialRuntimeSeconds
    )
    if (!commercialPolicy.valid) {
      setFormError(commercialPolicy.message)
      return
    }
    const confirmed = window.confirm(
      `Save "${form.title.trim()}" as a draft and send it to Production? Programme content: ${formatRuntime(programmeSeconds)}; narration source: ${createRecordedVoiceAssetId ? 'recorded voice' : `Murivo (${murivoLanguage}, ${Number(murivoSpeed).toFixed(2)}x)`}; selected advertisements: ${formatRuntime(commercialRuntimeSeconds)}; estimated final runtime: ${formatRuntime(estimatedFinalRuntimeSeconds)}.`
    )
    if (!confirmed) return

    setFormSaving(true)
    try {
      const saved = await saveCurrentCreateDraft()
      setCreateProductionContentId(saved.id)
      const production = await submitContentToProduction(
        saved.id,
        saved.title,
        { confirmed: true }
      )
      if (production) {
        setFormMessage('Draft saved and accepted by Production. Live status is shown below.')
      }
    } catch (error) {
      setFormError(error.message || 'Could not send this draft to Production.')
    } finally {
      setFormSaving(false)
    }
  }

  const handleNavigation = (page) => {
    activePageRef.current = page
    if (page !== 'Studio Theatre') {
      sessionStorage.removeItem('diraflow_studio_theatre_watching_video')
    }
    setActivePage(page)

    if (page === 'Projects') {
      loadContent()
    }

    if (page === 'Create') {
      setSelectedContent(null)
      resetCreateForm()
    }

    if (page === 'Morah AI Presenter') {
      setGenerationStarted(false)
    }

    if (page === 'Studio Theatre') {
      loadStudioPreferences()
    }

    if (page === 'Live News') {
      loadLiveNews()

      const permissions = currentUser?.permissions || []

      if (permissions.includes('commercial.read')) {
        loadLiveNewsCampaigns()
      } else {
        setLiveNewsCampaigns([])
        setLiveNewsCampaignsError('')
      }

      if (permissions.includes('commercial.create')) {
        loadLiveNewsCampaignAssets()
      } else {
        setLiveNewsCampaignAssets([])
        setLiveNewsCampaignAssetsError('')
      }
    }
  }

  const generateStarterScript = () => {
    setIsGeneratingScript(true)

    window.setTimeout(() => {
      const presenterName = selectedPresenter.name

      setScript(
        `Hello and welcome. I am ${presenterName}, your DiraFlow MediaAI presenter.

Today, I am presenting an important message for ${scriptAudience.toLowerCase()}.

Our objective is simple: ${scriptObjective.toLowerCase()}.

DiraFlow MediaAI helps organisations turn ideas, business information and important messages into professional AI-powered media. With an appropriate presenter, approved voice and structured script, teams can communicate consistently across presentations, marketing campaigns, internal communications and digital channels.

Our approach combines intelligent content preparation with professional media production, helping businesses move from an idea to a clear and engaging presentation.

Thank you for watching.`
      )

      setIsGeneratingScript(false)
    }, 650)
  }

  const estimatedDuration = useMemo(() => {
    const words = script
      .trim()
      .split(/\s+/)
      .filter(Boolean).length

    const seconds = words
      ? Math.round((words / (145 * Number(murivoSpeed || 1))) * 60)
      : 0

    const minutes = Math.floor(seconds / 60)
    const remaining = seconds % 60

    return `${String(minutes).padStart(2, '0')}:${String(
      remaining
    ).padStart(2, '0')}`
  }, [script, murivoSpeed])

  const presenterReady =
    Boolean(selectedPresenter) &&
    Boolean(selectedVoice) &&
    script.trim().length > 0

  const renderDashboard = () => (
    <>
      <section className="welcome-section">
        <div>
          <p className="eyebrow">
            COMMAND CENTER
          </p>

          <h1>{(() => {
            const hour = new Date().getHours()
            const greeting =
              hour < 12
                ? 'Good morning'
                : hour < 17
                  ? 'Good afternoon'
                  : 'Good evening'
            const firstName = currentUser?.firstName?.trim()
            const lastName = currentUser?.lastName?.trim()
            const displayName = firstName || lastName || 'Creator'

            return `${greeting}, ${displayName}.`
          })()}</h1>

          <p className="welcome-text">
            Turn ideas, documents and news into
            professional AI-powered media.
          </p>
        </div>

        {canCreateContent && (
        <button
          className="primary-button"
          onClick={() =>
            handleNavigation('Create')
          }
        >
          <span>+</span>
          Create Content
        </button>
        )}
      </section>

      <section className="quick-create">
        <div className="section-heading">
          <div>
            <h2>
              What would you like to create?
            </h2>

            <p>
              Start a new AI-powered production.
            </p>
          </div>
        </div>

        <div className="creation-grid">
          <button
            className="creation-card"
            onClick={() =>
              handleNavigation('Create')
            }
          >
            <div className="creation-icon document-icon">DOC</div>

            <div>
              <h3>Document to Video</h3>

              <p>
                Transform documents into engaging
                presentations.
              </p>
            </div>

            <span className="card-arrow">--&gt;</span>
          </button>

          <button
            className="creation-card"
            onClick={() =>
              handleNavigation('AI Presenter')
            }
          >
            <div className="creation-icon presenter-icon">PLAY</div>

            <div>
              <h3>AI Presenter</h3>

              <p>
                Create a presentation with an AI
                human presenter.
              </p>
            </div>

            <span className="card-arrow">--&gt;</span>
          </button>

          <button
            className="creation-card"
            onClick={() =>
              handleNavigation('Live News')
            }
          >
            <div className="creation-icon news-icon">NEWS</div>

            <div>
              <h3>Live News</h3>

              <p>
                Generate an AI-powered news
                presentation.
              </p>
            </div>

            <span className="card-arrow">--&gt;</span>
          </button>
        </div>
      </section>

      <section className="metric-grid dashboard-metrics">
        <MetricCard
          label="Total Content"
          value={statistics.total}
          icon="TC"
        />

        <MetricCard
          label="Drafts"
          value={statistics.drafts}
          icon="DR"
        />

        <MetricCard
          label="In Review"
          value={statistics.inReview}
          icon="RV"
        />

        <MetricCard
          label="Published"
          value={statistics.published}
          icon="PB"
        />
      </section>

      <section className="dashboard-grid">
        <div className="panel activity-panel">
          <div className="panel-heading">
            <div>
              <h2>Recent Content</h2>

              <p>
                Your latest content productions.
              </p>
            </div>

            <button
              className="text-button"
              onClick={() =>
                handleNavigation('Projects')
              }
            >
              View all
            </button>
          </div>

          {content.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">CD</div>

              <h3>No content yet</h3>

              <p>
                Your content productions will
                appear here.
              </p>

              <button
                className="secondary-button"
                onClick={() =>
                  handleNavigation('Create')
                }
              >
                Create your first content
              </button>
            </div>
          ) : (
            <div className="recent-content-list">
              {content
                .slice(0, 5)
                .map((item) => (
                  <button
                    key={item.id}
                    className="recent-content-row"
                    onClick={() => {
                      setSelectedContent(item)
                      handleNavigation(
                        'Projects'
                      )
                    }}
                  >
                    <div className="recent-content-main">
                      <strong>
                        {item.title}
                      </strong>

                      <span>
                        {formatType(item.type)} |{' '}
                        {formatDate(
                          item.updatedAt
                        )}
                      </span>
                    </div>

                    <StatusBadge
                      status={item.status}
                    />
                  </button>
                ))}
            </div>
          )}
        </div>

        <div className="panel status-panel">
          <div className="panel-heading">
            <div>
              <h2>MediaAI Status</h2>

              <p>Platform services</p>
            </div>

            <span
              className={`status-dot status-${apiStatus}`}
            >
              <span />
              {apiStatus === 'checking' &&
                'Checking'}

              {apiStatus === 'connected' &&
                'Operational'}

              {apiStatus === 'degraded' &&
                'Degraded'}

              {apiStatus === 'offline' &&
                'Offline'}
            </span>
          </div>

          <div className="status-list">
            <div className="status-row">
              <span>API Service</span>

              <strong
                className={
                  apiStatus === 'connected'
                    ? 'service-ready'
                    : 'service-muted'
                }
              >
                {apiStatus === 'connected'
                  ? 'Connected'
                  : apiStatus === 'checking'
                    ? 'Checking'
                    : 'Unavailable'}
              </strong>
            </div>

            <div className="status-row">
              <span>Database</span>

              <strong
                className={
                  apiStatus === 'connected'
                    ? 'service-ready'
                    : 'service-muted'
                }
              >
                {apiStatus === 'connected'
                  ? 'Connected'
                  : apiStatus === 'checking'
                    ? 'Checking'
                    : 'Unavailable'}
              </strong>
            </div>

            <div className="status-row">
              <span>AI Content Engine</span>

              <strong className="service-ready">
                Ready
              </strong>
            </div>

            <div className="status-row">
              <span>Media Processing</span>

              <strong className="service-ready">
                Ready
              </strong>
            </div>
          </div>
        </div>
      </section>
    </>
  )

  const renderCreate = () => {
    const savedScriptDrafts = content.filter(
      (item) =>
        item.type === 'SCRIPT' &&
        item.status === 'DRAFT' &&
        typeof item.body === 'string' &&
        item.body.trim()
    )
    const selectedCreateDraft = content.find((item) => item.id === createDraftId)
    const savedAttachmentAssets = (selectedCreateDraft?.mediaAttachments || [])
      .map((attachment) => attachment.mediaAsset)
      .filter(Boolean)
    const knownCreateAssets = [
      ...mediaAssets,
      ...(selectedCreateDraft?.mediaAssets || []),
      ...savedAttachmentAssets,
    ]
    const knownCreateAssetsById = new Map(
      knownCreateAssets.map((asset) => [asset.id, asset])
    )
    const attachedVisualAssets = createVisualAssetIds
      .map((id) => knownCreateAssetsById.get(id))
      .filter(Boolean)
    const availableVisualAssets = mediaAssets.filter(
      (asset) =>
        asset.status === 'AVAILABLE' &&
        !asset.isAdvertisement &&
        visualAssetMimeTypes.has(asset.mimeType)
    )
    const availableRecordedVoiceAssets = mediaAssets.filter(
      (asset) =>
        asset.status === 'AVAILABLE' &&
        ['audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg'].includes(asset.mimeType)
    )
    const recordedVoiceAsset =
      knownCreateAssetsById.get(createRecordedVoiceAssetId) ||
      recordedVoiceInspection
    const approvedVideoContent = content.filter(
      (item) => item.type === 'VIDEO' && item.status === 'APPROVED'
    )
    const filteredApprovedVideoContent = approvedVideoContent.filter((item) =>
      (item.title || '').toLowerCase().includes(
        approvedVideoContentSearch.trim().toLowerCase()
      )
    )
    const programmeSeconds = Number(programmeDurationMinutes) * 60
    const selectedCommercialRuntimeSeconds = selectedCommercialAssets.reduce(
      (total, asset) => total + asset.durationSeconds,
      0
    )
    const commercialInspectionPending =
      commercialAssetIds.length > 0 &&
      (commercialAssetsLoading ||
        selectedCommercialAssets.length !== commercialAssetIds.length)
    const estimatedFinalRuntimeSeconds =
      programmeSeconds + selectedCommercialRuntimeSeconds
    const createCommercialPolicy = getMacusCommercialPolicy(
      programmeSeconds,
      commercialAssetIds.length,
      selectedCommercialRuntimeSeconds
    )
        const recordedVoiceDurationMatches = Boolean(
          createRecordedVoiceAssetId &&
          recordedVoiceInspection?.id === createRecordedVoiceAssetId &&
          Number.isSafeInteger(recordedVoiceInspection.durationFrames) &&
          Math.abs(recordedVoiceInspection.durationFrames - programmeSeconds * 30) <= 1
        )
    const selectedScriptWordCount = form.body.trim()
      ? form.body.trim().split(/\s+/).filter(Boolean).length
      : 0

    return (
      <section className="workspace-page">
      <div className="page-heading-row">
        <div>
          <p className="eyebrow">
            CONTENT CREATION
          </p>

          <h1>Create Content</h1>

          <p className="page-description">
            Select or write a script, configure the production, save a draft,
            then confirm a separate handoff.
          </p>
        </div>

        <button
          className="secondary-button"
          onClick={() =>
            handleNavigation('Projects')
          }
        >
          Open Command Center
        </button>
      </div>

      <form
        className="content-form-panel"
        onSubmit={handleCreateContent}
      >
        <div className="form-section">
          <div className="form-section-heading">
            <h2>Content details</h2>

            <p>
              Define the content asset before it
              enters the production workflow.
            </p>
          </div>

          <div className="form-grid">
            <label className="field field-wide">
              <span>Saved script drafts</span>
              <select
                value={createDraftId}
                onChange={(event) => {
                  const selectedId = event.target.value
                  setCreateDraftId(selectedId)
                  setCreateProductionContentId('')
                  setFormMessage('')
                  setFormError('')
                  if (!selectedId) {
                    setCreateVisualAssetIds([])
                    setCreateRecordedVoiceAssetId('')
                    setRecordedVoiceInspection(null)
                    commercialAssetIdsRef.current = []
                    setCommercialAssetIds([])
                    setSelectedCommercialAssets([])
                    setCommercialAssetsError('')
                    return
                  }
                  const selected = savedScriptDrafts.find(
                    (item) => item.id === selectedId
                  )
                  if (!selected) return
                  const linkedAttachments = selected.mediaAttachments || []
                  const linkedVisualIds = linkedAttachments
                    .filter((attachment) => attachment.role === 'VISUAL')
                    .map((attachment) => attachment.mediaAsset?.id)
                    .filter(Boolean)
                  const legacyVisualIds = (selected.mediaAssets || [])
                    .filter((asset) =>
                      (asset.mimeType?.startsWith('image/') ||
                        asset.mimeType?.startsWith('video/')) &&
                      !asset.isAdvertisement
                    )
                    .map((asset) => asset.id)
                  setCreateVisualAssetIds([...new Set([...legacyVisualIds, ...linkedVisualIds])])
                  const recordedAttachment = linkedAttachments.find(
                    (attachment) => attachment.role === 'RECORDED_VOICE'
                  )
                  const recordedAsset = recordedAttachment?.mediaAsset
                  setCreateRecordedVoiceAssetId(recordedAsset?.id || '')
                  setRecordedVoiceInspection(
                    recordedAsset && recordedAttachment.durationFrames
                      ? {
                          ...recordedAsset,
                          durationFrames: recordedAttachment.durationFrames,
                          durationSeconds:
                            recordedAttachment.durationSeconds ??
                            recordedAttachment.durationFrames / 30,
                        }
                      : null
                  )
                  const advertisementIds = linkedAttachments
                    .filter((attachment) => attachment.role === 'ADVERTISEMENT')
                    .map((attachment) => attachment.mediaAsset?.id)
                    .filter(Boolean)
                  commercialAssetIdsRef.current = advertisementIds
                  setCommercialAssetIds(advertisementIds)
                  setSelectedCommercialAssets([])
                  setCommercialAssetsError('')
                  handleCommercialAssetSelectionChange(advertisementIds)
                  updateCreateFormFromUser({
                    title: selected.title || '',
                    description: selected.description || '',
                    type: 'SCRIPT',
                    body: selected.body || '',
                  })
                }}
              >
                <option value="">New script (use the fields below)</option>
                {savedScriptDrafts.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </select>
              <small>
                Only editable script drafts are listed. Selecting one keeps its
                existing attached media assets.
              </small>
            </label>

            <label className="field field-wide">
              <span>Title</span>

              <input
                value={form.title}
                onChange={(event) =>
                  updateCreateFormFromUser((current) => ({
                    ...current,
                    title: event.target.value,
                  }))
                }
                placeholder="e.g. Q4 Business Growth Presentation"
                required
              />
            </label>

            <label className="field">
              <span>Content type</span>

              <select
                value={form.type}
                onChange={(event) =>
                  updateCreateFormFromUser((current) => ({
                    ...current,
                    type: event.target.value,
                  }))
                }
              >
                {contentTypes.map((type) => (
                  <option
                    key={type}
                    value={type}
                  >
                    {formatType(type)}
                  </option>
                ))}
              </select>
            </label>

            <label className="field field-wide">
              <span>Description</span>

              <textarea
                value={form.description}
                onChange={(event) =>
                  updateCreateFormFromUser((current) => ({
                    ...current,
                    description:
                      event.target.value,
                  }))
                }
                placeholder="Briefly describe the purpose of this content."
                rows={4}
              />
            </label>

            <div className="form-section script-document-upload">
              <div className="form-section-heading">
                <h2>Import a script document</h2>
                <p>Upload DOCX, PDF or TXT. The original and extracted versions are retained in Library.</p>
              </div>
              {renderScriptUploadStages()}
              <input id="create-script-document-file" type="file" accept=".docx,.pdf,.txt" disabled={scriptUploadLoading} onChange={handleScriptDocumentFileSelection} />
              {selectedScriptDocumentFile && <div className="script-document-metadata"><label>Document title<input type="text" value={scriptDocumentTitle} maxLength={200} disabled={scriptUploadLoading} onChange={(event) => setScriptDocumentTitle(event.target.value)} /></label><label>Document description<textarea rows={2} value={scriptDocumentDescription} disabled={scriptUploadLoading} onChange={(event) => setScriptDocumentDescription(event.target.value)} /></label><p>Original file: {selectedScriptDocumentFile.name}</p>{!scriptDocumentUploaded ? (
  <button type="button" className="secondary-button" onClick={handleUploadSelectedScriptDocument} disabled={scriptUploadLoading || !scriptDocumentTitle.trim()}>Upload document</button>
) : (
  <button type="button" className="secondary-button" onClick={handleExtractUploadedScriptDocument} disabled={scriptUploadLoading}>Extract document</button>
)}</div>}
              {scriptUploadLoading && <p role="status">{scriptUploadMessage}</p>}
              {scriptUploadLoading && scriptUploadProgress && <progress className="script-upload-progress" max="100" value={scriptUploadProgress.percent} aria-label="PDF extraction progress" />}
              {scriptUploadError && <p className="script-upload-error" role="alert">{scriptUploadError}</p>}
              {!scriptUploadLoading && scriptUploadMessage && <p className="script-upload-message" role="status">{scriptUploadMessage}</p>}
              {pendingExtractedScript && (
                <div className="script-extraction-review">
                  <h3>Review extracted script</h3>
              <p>File: {pendingExtractedScript.fileName} - {pendingExtractedScript.wordCount} words</p>
                  <textarea aria-label="Review and edit extracted script" value={pendingExtractedScript.text} onChange={(event) => setPendingExtractedScript((current) => current ? { ...current, text: event.target.value } : current)} rows={10} />
                  <div className="script-upload-actions">
                    <button type="button" onClick={applyExtractedScript}>Use extracted script in draft</button>
                    <button type="button" onClick={() => { setPendingExtractedScript(null); setScriptUploadMessage('Import cancelled. Your current content was kept.') }}>Cancel</button>
                  </div>
                </div>
              )}
              <button type="button" className="secondary-button" onClick={handleSavePreparedScript} disabled={!scriptLibraryItemId || !scriptExtractedVersionId || !form.body.trim() || scriptUploadLoading}>Save Prepared Script to Library</button>
            </div>

<label className="field field-wide">
              <span>
    Content body / script
              </span>

              <textarea
                value={form.body}
                onChange={(event) =>
                  updateCreateFormFromUser((current) => ({
                    ...current,
                    body: event.target.value,
                  }))
                }
                placeholder="Enter the full programme script..."
                rows={12}
              />
            </label>
          </div>
        </div>

        <div className="form-section create-production-section">
          <div className="form-section-heading">
            <h2>Production configuration</h2>
            <p>
              Programme duration is script content only. Selected advertisements
              are inserted between programme segments and add to total runtime.
            </p>
          </div>

          <div className="form-grid">
            <label className="field">
              <span>Programme duration</span>
              <select
                value={programmeDurationMinutes}
                onChange={(event) =>
                  setProgrammeDurationMinutes(Number(event.target.value))
                }
              >
                {Array.from({ length: 45 }, (_, index) => index + 1).map(
                  (duration) => (
                    <option key={duration} value={duration}>
                      {duration} minutes
                    </option>
                  )
                )}
              </select>
            </label>

            <label className="field">
              <span>Narration language</span>
              <select
                value={murivoLanguage}
                onChange={(event) => setMurivoLanguage(event.target.value)}
              >
                {productionLanguages.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span>Murivo speaker ID</span>
              <input
                type="number"
                min="0"
                step="1"
                value={murivoSpeaker}
                disabled={Boolean(createRecordedVoiceAssetId)}
                onChange={(event) =>
                  setMurivoSpeaker(
                    event.target.value === '' ? '' : Number(event.target.value)
                  )
                }
              />
            </label>

            <label className="field">
              <span>Speech speed</span>
              <input
                type="number"
                min="0.1"
                max="2"
                step="0.05"
                value={murivoSpeed}
                disabled={Boolean(createRecordedVoiceAssetId)}
                onChange={(event) =>
                  setMurivoSpeed(
                    event.target.value === '' ? '' : Number(event.target.value)
                  )
                }
              />
            </label>

            <label className="field">
              <span>Output resolution</span>
              <select
                value={productionResolution}
                onChange={(event) => setProductionResolution(event.target.value)}
              >
                <option value="720p">720p</option>
                <option value="1080p">1080p</option>
                <option value="4k">4K</option>
              </select>
            </label>

            <section className="field field-wide create-visual-assets">
              <h3>Recorded Voice</h3>
              <p>
                Choose one available Library audio file as the narration source.
                When selected, Murivo narration is not generated or mixed in.
              </p>
              <label>
                <span>Select an existing audio asset</span>
                <select
                  value={createRecordedVoiceAssetId}
                  disabled={visualAssetUploading || formSaving}
                  onChange={(event) => inspectRecordedVoiceAsset(event.target.value)}
                >
                  <option value="">Use Murivo-generated narration</option>
                  {availableRecordedVoiceAssets.map((asset) => (
                    <option key={asset.id} value={asset.id}>
                      {asset.originalFilename} · {asset.mimeType}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Upload recorded narration audio</span>
                <input
                  type="file"
                  accept="audio/mpeg,audio/mp4,audio/wav,audio/ogg"
                  disabled={visualAssetUploading || formSaving}
                  onChange={handleCreateRecordedVoiceUpload}
                />
              </label>
              {recordedVoiceInspectionLoading && (
                <p role="status">Verifying recorded audio and duration…</p>
              )}
              {createRecordedVoiceAssetId && recordedVoiceAsset && (
                <article className="create-selected-asset">
                  <strong>{recordedVoiceAsset.originalFilename}</strong>
                  <p>{recordedVoiceAsset.mimeType} · {recordedVoiceAsset.status || 'AVAILABLE'}</p>
                  <p>
                    Duration:{' '}
                    {recordedVoiceInspection
                      ? formatRuntime(recordedVoiceInspection.durationSeconds)
                      : 'not yet verified'}
                  </p>
                  {recordedVoiceInspection && !recordedVoiceDurationMatches && (
                    <p className="script-upload-error" role="alert">
                      This recording must match the selected programme duration
                      within one video frame before production.
                    </p>
                  )}
                  <MediaAssetPreview asset={recordedVoiceAsset} />
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => {
                      setCreateRecordedVoiceAssetId('')
                      setRecordedVoiceInspection(null)
                    }}
                  >
                    Detach recording
                  </button>
                </article>
              )}
              <p role="status">
                Narration source: {createRecordedVoiceAssetId ? 'Recorded Voice' : 'Murivo'}
              </p>
            </section>

            <section className="field field-wide create-visual-assets">
              <h3>Approved Advertisement Videos (Optional)</h3>
              <p>
                Add an existing approved advertisement or upload a new video.
                Uploading does not approve it; classification is a separate
                authorised action. No selection means no commercial breaks.
              </p>
              {mediaError && <p className="script-upload-error" role="alert">{mediaError}</p>}
              {mediaFeedback && <p role="status">{mediaFeedback}</p>}
              <label className="commercial-content-association">
                <span>Associate an upload with approved video content</span>
                <input
                  type="search"
                  value={approvedVideoContentSearch}
                  onChange={(event) =>
                    setApprovedVideoContentSearch(event.target.value)
                  }
                  placeholder="Search approved video content by title"
                  aria-label="Search approved video content by title"
                />
                <select
                  value={advertisementApprovalContentId}
                  onChange={(event) => setAdvertisementApprovalContentId(event.target.value)}
                >
                  <option value="">Choose approved video content</option>
                  {filteredApprovedVideoContent.map((item) => (
                    <option key={item.id} value={item.id}>{item.title}</option>
                  ))}
                </select>
              </label>
              {approvedVideoContent.length === 0 && (
                <p className="commercial-library-empty">
                  No approved video content is available for this upload
                  association.
                </p>
              )}
              <input
                ref={advertisementUploadInputRef}
                className="commercial-upload-input"
                type="file"
                accept="video/mp4,video/webm"
                disabled={!canCreateContent || visualAssetUploading || formSaving}
                onChange={handleCreateAdvertisementUpload}
                aria-label="Upload advertisement video"
              />
              <div className="commercial-ad-actions">
                <button
                  type="button"
                  className="secondary-button"
                  disabled={
                    !canCreateContent ||
                    !advertisementApprovalContentId ||
                    visualAssetUploading ||
                    formSaving
                  }
                  onClick={() => advertisementUploadInputRef.current?.click()}
                >
                  {visualAssetUploading
                    ? 'Uploading advertisement…'
                    : 'Upload advertisement video'}
                </button>
                <span>
                  Choose approved video content above before uploading a new
                  advertisement.
                </span>
              </div>
              <form
                className="video-association-search"
                onSubmit={(event) => {
                  event.preventDefault()
                  loadVideoAssociationCandidates(videoAssociationSearch)
                }}
              >
                <label>
                  <span>Find a saved video to classify or unclassify</span>
                  <input
                    type="search"
                    value={videoAssociationSearch}
                    onChange={(event) => setVideoAssociationSearch(event.target.value)}
                    placeholder="Search filename or approved-content title"
                    aria-label="Search eligible videos by filename or title"
                  />
                </label>
                <button type="submit" className="secondary-button">
                  Search videos
                </button>
                {videoAssociationCandidate && (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => setVideoAssociationCandidate(null)}
                  >
                    Clear selection
                  </button>
                )}
              </form>
              {videoAssociationLoading && (
                <p role="status">Searching eligible Library videos…</p>
              )}
              {videoAssociationError && (
                <p className="script-upload-error" role="alert">
                  {videoAssociationError}
                </p>
              )}
              {videoAssociationCandidates.length > 0 && (
                <div className="video-association-results" role="list">
                  {videoAssociationCandidates.map((asset) => (
                    <article className="video-association-result" key={asset.id}>
                      <div>
                        <strong>{asset.originalFilename}</strong>
                        <span>
                          {asset.contentTitle || 'Approved content'} · {asset.mimeType} · {asset.status}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => setVideoAssociationCandidate(asset)}
                      >
                        Select
                      </button>
                    </article>
                  ))}
                </div>
              )}
              {videoAssociationSearch.trim() &&
                !videoAssociationLoading &&
                !videoAssociationError &&
                videoAssociationCandidates.length === 0 && (
                  <p className="commercial-library-empty">
                    No available video linked to approved content matched that
                    search.
                  </p>
                )}
              {videoAssociationCandidate && (
                <article className="create-selected-asset">
                  <strong>{videoAssociationCandidate.originalFilename}</strong>
                  <p>
                    {videoAssociationCandidate.contentTitle || 'Approved content'} ·{' '}
                    {videoAssociationCandidate.mimeType} ·{' '}
                    {videoAssociationCandidate.status} ·{' '}
                    {videoAssociationCandidate.isAdvertisement
                      ? 'Approved advertisement'
                      : 'Pending explicit advertisement approval'}
                  </p>
                  <MediaAssetPreview asset={videoAssociationCandidate} />
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={
                      !canCreateContent ||
                      videoAssociationCandidate.status !== 'AVAILABLE'
                    }
                    onClick={() =>
                      handleAdvertisementClassification(videoAssociationCandidate)
                    }
                  >
                    {videoAssociationCandidate.isAdvertisement
                      ? 'Unmark advertisement'
                      : 'Mark as advertisement'}
                  </button>
                </article>
              )}
              {renderCommercialAssetPicker()}
            </section>

            <div className="create-runtime-estimate field-wide" aria-live="polite">
              <p>
                <strong>Programme content:</strong>{' '}
                {formatRuntime(programmeSeconds)}
              </p>
              <p>
                <strong>Additional advertisements:</strong>{' '}
                {commercialInspectionPending
                  ? 'duration verification pending'
                  : formatRuntime(selectedCommercialRuntimeSeconds)}
              </p>
              <p>
                <strong>Estimated final runtime:</strong>{' '}
                {commercialInspectionPending
                  ? 'available after advert verification'
                  : formatRuntime(estimatedFinalRuntimeSeconds)}
              </p>
              {!commercialInspectionPending && !createCommercialPolicy.valid && (
                <p className="script-upload-error" role="alert">
                  {createCommercialPolicy.message}
                </p>
              )}
              {createCommercialPolicy.maxCommercials !== null && (
                <small>
                  Maximum {createCommercialPolicy.maxCommercials} advertisement(s) for this programme duration.
                  {programmeSeconds >= 30 * 60 ? ' Combined advertisements may total no more than 15 minutes.' : ''}
                </small>
              )}
              <small>
                The backend validates programme length independently; advert
                duration is added on top and never deducted from it.
              </small>
            </div>

            <section className="field field-wide create-visual-assets">
              <h3>Visual Media / Media Library Attachments</h3>
              <p>Select eligible existing images and videos or upload a new asset. Detaching removes only the draft link.</p>
              {mediaError && <p className="script-upload-error" role="alert">{mediaError}</p>}
              {mediaLoading && <p role="status">Loading Media Library assets…</p>}
              {attachedVisualAssets.length ? (
                attachedVisualAssets.map((asset) => (
                  <article className="create-selected-asset" key={asset.id}>
                    <strong>{asset.originalFilename}</strong>
                    <p>{asset.mimeType} · {asset.status}</p>
                    <MediaAssetPreview asset={asset} />
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() =>
                        setCreateVisualAssetIds((current) =>
                          current.filter((id) => id !== asset.id)
                        )
                      }
                    >
                      Detach from draft
                    </button>
                  </article>
                ))
              ) : (
                <p>No visual media is selected for this draft.</p>
              )}
              <label>
                <span>Select existing eligible Library images and videos</span>
                <select
                  multiple
                  size={Math.min(Math.max(availableVisualAssets.length, 3), 8)}
                  value={createVisualAssetIds}
                  disabled={mediaLoading || availableVisualAssets.length === 0}
                  onChange={(event) =>
                    setCreateVisualAssetIds(
                      Array.from(event.target.selectedOptions, (option) => option.value)
                    )
                  }
                >
                  {availableVisualAssets.map((asset) => (
                    <option key={asset.id} value={asset.id}>
                      {asset.originalFilename} · {asset.mimeType}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Upload an image or video to the Media Library</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm"
                  disabled={visualAssetUploading || formSaving}
                  onChange={handleCreateVisualAssetUpload}
                />
              </label>
              {mediaHasMore && (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={mediaLoading}
                  onClick={() => loadMediaAssets({ append: true })}
                >
                  {mediaLoading ? 'Loading Library assets…' : 'Load more Library assets'}
                </button>
              )}
              {visualAssetUploading && <span role="status">Uploading and verifying media asset…</span>}
            </section>

            <div className="create-script-check field-wide">
              <strong>Script check</strong>
              <span>{selectedScriptWordCount.toLocaleString()} words entered</span>
              <small>
                Word count is a guide only. Murivo duration is measured from the
                generated audio for the selected language, speaker and speed;
                recorded narration uses the measured audio-file duration.
                Production stops rather than padding or time-stretching audio
                that does not match the selected programme duration.
              </small>
            </div>
          </div>
        </div>

        {formMessage && (
          <div className="form-alert form-alert-success">
            {formMessage}
          </div>
        )}

        {formError && (
          <div className="form-alert form-alert-error">
            {formError}
          </div>
        )}
        {contentError && (
          <div className="form-alert form-alert-error" role="alert">
            {contentError}
          </div>
        )}

        {productionStatusLoading && (
          <div className="detail-section production-handoff-status">
            <span className="detail-label">Production status</span>
            <p role="status">Loading production status...</p>
          </div>
        )}
        {productionStatus && createDraftId === productionStatusContentId && (
          <div className="detail-section production-handoff-status create-production-status">
            <span className="detail-label">Production status</span>
            <p>
              Programme {formatRuntime(productionStatus.job.programmeDurationSeconds)} + advertisements{' '}
              {formatRuntime(productionStatus.job.commercialDurationSeconds)} = final runtime{' '}
              {formatRuntime(productionStatus.job.finalDurationSeconds)}
            </p>
            <p>
              <strong>{productionStatus.job.status}</strong>
              {' · '}
              {productionStatus.job.completedSegments} of {productionStatus.job.totalSegments} segments
              {' · '}
              {productionStatus.progress}% overall
            </p>
            <progress
              max="100"
              value={productionStatus.progress}
              aria-label="Overall production progress"
            />
            {productionStatus.job.errorMessage && (
              <p className="form-alert form-alert-error" role="alert">
                {productionStatus.job.errorMessage}
              </p>
            )}
            {productionJobDetailError && (
              <p className="form-alert form-alert-error" role="alert">
                {productionJobDetailError}
              </p>
            )}
            {productionJobDetail?.segments?.length > 0 && (
              <ol className="production-segment-list" aria-label="Segment-level progress">
                {productionJobDetail.segments.map((segment) => (
                  <li key={segment.id}>
                    <span>Segment {segment.sequence}</span>
                    <strong>{segment.status}</strong>
                    {segment.errorMessage && <span role="alert">{segment.errorMessage}</span>}
                  </li>
                ))}
              </ol>
            )}
            {productionStatus.job.outputMediaAssetId && (
              <button
                type="button"
                className="secondary-button"
                onClick={() =>
                  handleMediaPreview({
                    id: productionStatus.job.outputMediaAssetId,
                    originalFilename: `${form.title || 'Completed production'}.mp4`,
                    mimeType: 'video/mp4',
                  })
                }
              >
                Open completed video
              </button>
            )}
          </div>
        )}

        <div className="form-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={resetCreateForm}
          >
            Clear
          </button>

          <button
            type="submit"
            className="primary-button"
            disabled={formSaving || visualAssetUploading}
          >
            {formSaving
              ? 'Saving...'
              : 'Save as Draft'}
          </button>

        </div>
      </form>
      </section>
    )
  }

  const renderAIPresenter = () => {
    const stages = [
      {
        number: 1,
        title: 'Presenter',
        subtitle: 'Choose your persona',
      },
      {
        number: 2,
        title: 'Voice',
        subtitle: 'Select approved voice',
      },
      {
        number: 3,
        title: 'Script',
        subtitle: 'Create your message',
      },
      {
        number: 4,
        title: 'Production',
        subtitle: 'Configure & preview',
      },
    ]

    return (
      <section className="workspace-page presenter-studio">
        <style>{presenterStyles}</style>

        <div className="presenter-hero">
          <div className="presenter-hero-copy">
            <p className="eyebrow">
              AI MEDIA PRODUCTION
            </p>

            <h1>AI Presenter Studio</h1>

            <p className="presenter-hero-text">
              Create professional AI-powered presentations
              by combining a validated presenter persona,
              approved voice, intelligent script and
              production settings.
            </p>
          </div>

          <div className="presenter-readiness">
            <span className="presenter-readiness-label">
              Production status
            </span>

            <div className="presenter-readiness-value">
              <span className="presenter-readiness-dot" />

              {presenterReady
                ? 'Ready for production'
                : 'Configuration in progress'}
            </div>
          </div>
        </div>

        <div className="presenter-stepper">
          {stages.map((stage) => (
            <button
              key={stage.number}
              className={`presenter-step ${
                presenterStage === stage.number
                  ? 'active'
                  : ''
              } ${
                presenterStage > stage.number
                  ? 'complete'
                  : ''
              }`}
              onClick={() =>
                setPresenterStage(stage.number)
              }
            >
              <span className="presenter-step-number">
                {presenterStage > stage.number
                  ? '?'
                  : stage.number}
              </span>

              <span className="presenter-step-copy">
                <strong>{stage.title}</strong>
                <span>{stage.subtitle}</span>
              </span>
            </button>
          ))}
        </div>

        <div className="presenter-workspace">
          <div className="presenter-main-panel">
            {presenterStage === 1 && (
              <>
                <div className="presenter-panel-heading">
                  <h2>Choose your presenter</h2>

                  <p>
                    Select the persona that will deliver
                    your presentation. System presenters
                    are available for immediate use.
                  </p>
                </div>

                <div className="presenter-option-grid">
                  {presenterOptions.map((presenter) => (
                    <button
                      key={presenter.id}
                      className={`presenter-option-card ${
                        selectedPresenter.id ===
                        presenter.id
                          ? 'selected'
                          : ''
                      }`}
                      onClick={() =>
                        setSelectedPresenter(
                          presenter
                        )
                      }
                    >
                      <div className="presenter-avatar">
                        {presenter.initials}
                      </div>

                      <div className="presenter-option-content">
                        <h3>
                          {presenter.name}
                        </h3>

                        <span className="presenter-option-role">
                          {presenter.role}
                        </span>

                        <p>
                          {presenter.description}
                        </p>

                        <span className="presenter-category">
                          {presenter.category}
                        </span>
                      </div>

                      {selectedPresenter.id ===
                        presenter.id && (
                        <span className="presenter-selected-check">&#10003;</span>
                      )}
                    </button>
                  ))}
                </div>

                <div className="production-actions">
                  <span className="presenter-footer-note">
                    Persona validation will be connected
                    to the production service in the next
                    backend phase.
                  </span>

                  <button
                    className="primary-button"
                    onClick={() =>
                      setPresenterStage(2)
                    }
                  >
                    Continue to Voice ?
                  </button>
                </div>
              </>
            )}

            {presenterStage === 2 && (
              <>
                <div className="presenter-panel-heading">
                  <h2>Select an approved voice</h2>

                  <p>
                    Choose the voice that will deliver
                    your selected presenter persona.
                  </p>
                </div>

                <div className="voice-preview-settings">
                  <div className="voice-preview-setting">
                    <label htmlFor="voice-preview-language">
                      Preview language
                    </label>
                    <select
                      id="voice-preview-language"
                      value={previewLanguage}
                      onChange={(event) => {
                        const language = event.target.value
                        setPreviewLanguage(language)
                        setPreviewSpeed(
                          String(previewLanguageSettings[language]?.speed ?? 1)
                        )
                      }}
                    >
                      {Object.keys(previewLanguageSettings).map((language) => (
                        <option key={language} value={language}>
                          {language}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="voice-preview-setting">
                    <label htmlFor="voice-preview-speed">
                      Speaking speed
                    </label>
                    <select
                      id="voice-preview-speed"
                      value={previewSpeed}
                      onChange={(event) => setPreviewSpeed(event.target.value)}
                    >
                      <option value="0.7">Extra slow (0.7x)</option>
                      <option value="0.75">Slow (0.75x)</option>
                      <option value="0.8">Gentle (0.8x)</option>
                      <option value="0.85">Measured (0.85x)</option>
                      <option value="0.9">Steady (0.9x)</option>
                      <option value="1">Normal (1.0x)</option>
                      <option value="1.1">Fast (1.1x)</option>
                    </select>
                  </div>
                </div>
                <div className="voice-grid">
  {voiceOptions.map((voice) => (
    <div
      key={voice.id}
      className={`voice-card ${
        selectedVoice.id === voice.id ? 'selected' : ''
      }`}
      onClick={() => setSelectedVoice(voice)}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          setSelectedVoice(voice)
        }
      }}
    >
      <div className="voice-selection-indicator" aria-hidden="true">{selectedVoice.id === voice.id ? 'Selected' : ''}</div>

      <div className="voice-copy">
        <strong>
          {voice.name}
        </strong>

        <span>
          {voice.language} | {voice.accent}
        </span>

        <span>
          {voice.style} | {voice.gender}
        </span>
      </div>

      <button
        type="button"
        className="voice-preview"
        onClick={(event) => {
          event.stopPropagation()
          previewVoice(voice)
        }}
        title={`${previewingVoiceId === voice.id ? 'Stop' : 'View'} preview for ${voice.name}`}
        aria-label={`${previewingVoiceId === voice.id ? 'Stop' : 'View'} preview for ${voice.name}`}
      >
        <span className="voice-preview-icon" aria-hidden="true">
          {previewingVoiceId === voice.id ? 'Stop' : 'Play'}
        </span>
        <span>
          {previewingVoiceId === voice.id ? 'Stop preview' : 'View preview'}
        </span>
      </button>
    </div>
  ))}
</div>

<div className="production-actions">
                  <button
                    className="secondary-button"
                    onClick={() =>
                      setPresenterStage(1)
                    }
                  >
                    Back
                  </button>

                  <button
                    className="primary-button"
                    onClick={() =>
                      setPresenterStage(3)
                    }
                  >
                    Continue to Script
                  </button>
                </div>
              </>
            )}

            {presenterStage === 3 && (
              <>
                <div className="presenter-panel-heading">
                  <h2>Script Studio</h2>

                  <p>
                    Define the message, audience and tone
                    before sending it to the production
                    engine.
                  </p>
                </div>

                <div className="script-document-upload">
                  <label htmlFor="script-document-file">Upload a script document</label>
                  <p>Word (.docx), PDF (.pdf) or plain text (.txt). Maximum file size: 50 MB.</p>
                  <input
                    id="script-document-file"
                    type="file"
                    accept=".docx,.pdf,.txt"
                    disabled={scriptUploadLoading}
                    onChange={handleScriptDocumentFileSelection}
                  />
                  {selectedScriptDocumentFile && <div className="script-document-metadata"><label>Document title<input type="text" value={scriptDocumentTitle} maxLength={200} disabled={scriptUploadLoading} onChange={(event) => setScriptDocumentTitle(event.target.value)} /></label><label>Document description<textarea rows={2} value={scriptDocumentDescription} disabled={scriptUploadLoading} onChange={(event) => setScriptDocumentDescription(event.target.value)} /></label><p>Original file: {selectedScriptDocumentFile.name}</p>{!scriptDocumentUploaded ? (
  <button type="button" className="secondary-button" onClick={handleUploadSelectedScriptDocument} disabled={scriptUploadLoading || !scriptDocumentTitle.trim()}>Upload document</button>
) : (
  <button type="button" className="secondary-button" onClick={handleExtractUploadedScriptDocument} disabled={scriptUploadLoading}>Extract document</button>
)}</div>}
                  {scriptUploadLoading && (
                    <p role="status">{scriptUploadMessage}</p>
                  )}
                  {scriptUploadLoading && scriptUploadProgress && (
                    <progress className="script-upload-progress" max="100" value={scriptUploadProgress.percent} aria-label="PDF extraction progress" />
                  )}
                  {scriptUploadError && (
                    <p className="script-upload-error" role="alert">{scriptUploadError}</p>
                  )}
                  {!scriptUploadLoading && scriptUploadMessage && (
                    <p className="script-upload-message" role="status">{scriptUploadMessage}</p>
                  )}

                  {pendingExtractedScript && (
                    <div className="script-extraction-review">
                      <h3>Review extracted script</h3>
                      <p>
                        File: {pendingExtractedScript.fileName}
                        {' · '}
                        {pendingExtractedScript.wordCount ?? pendingExtractedScript.text.trim().split(/\s+/).filter(Boolean).length} words
                      </p>
                      <textarea
                        aria-label="Review and edit extracted script before replacing the current script"
                        value={pendingExtractedScript.text}
                        onChange={(event) =>
                          setPendingExtractedScript((current) =>
                            current ? { ...current, text: event.target.value } : current
                          )
                        }
                        rows={10}
                      />
                      <div className="script-upload-actions">
                        <button type="button" onClick={applyExtractedScript}>
                          Replace current script
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPendingExtractedScript(null)
                            setScriptUploadMessage('Import cancelled. Your current script was kept.')
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="script-layout">
                  <div>
                    <textarea
                      className="script-editor"
                      value={script}
                      onChange={(event) =>
                        setScript(
                          event.target.value
                        )
                      }
                      placeholder="Write your presentation script..."
                    />

                    <div className="script-meta">
                      <span>
                        {
                          script
                            .trim()
                            .split(/\s+/)
                            .filter(Boolean)
                            .length
                        }{' '}
                        words
                      </span>

                      <span>
                        Rough text estimate (~145 words/min at selected speed):{' '}
                        {estimatedDuration}
                      </span>
                    </div>
                    <p className="script-runtime-note">
                      This is only a rough estimate. Murivo narration is measured
                      after generation; a duration mismatch is rejected rather
                      than padded, looped or time-stretched.
                    </p>
                  </div>

                  <div className="script-controls">
                    <div className="presenter-field">
                      <label htmlFor="script-video-project">Link script to video project</label>
                      <select id="script-video-project" value={selectedVideoProjectId} onChange={(event) => setSelectedVideoProjectId(event.target.value)}>
                        <option value="">Save to Library only</option>
                        {videoProjects.map((project) => (
                          <option key={project.id} value={project.id}>{project.title} ({project.status})</option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={scriptUploadLoading || !scriptLibraryItemId || !scriptExtractedVersionId || !script.trim()}
                      onClick={handleSavePreparedScript}
                    >
                      Save Prepared Script to Library
                    </button>
                    <div className="presenter-field">
                      <label>
                        Presentation objective
                      </label>

                      <select
                        value={scriptObjective}
                        onChange={(event) =>
                          setScriptObjective(
                            event.target.value
                          )
                        }
                      >
                        <option>
                          Business presentation
                        </option>

                        <option>
                          Product introduction
                        </option>

                        <option>
                          Marketing campaign
                        </option>

                        <option>
                          Executive announcement
                        </option>

                        <option>
                          Educational briefing
                        </option>

                        <option>
                          News presentation
                        </option>
                      </select>
                    </div>

                    <div className="presenter-field">
                      <label>
                        Target audience
                      </label>

                      <input
                        value={scriptAudience}
                        onChange={(event) =>
                          setScriptAudience(
                            event.target.value
                          )
                        }
                      />
                    </div>

                    <div className="presenter-field">
                      <label>
                        Tone
                      </label>

                      <select
                        value={scriptTone}
                        onChange={(event) =>
                          setScriptTone(
                            event.target.value
                          )
                        }
                      >
                        <option>
                          Professional
                        </option>

                        <option>
                          Executive
                        </option>

                        <option>
                          Conversational
                        </option>

                        <option>
                          Persuasive
                        </option>

                        <option>
                          Educational
                        </option>

                        <option>
                          News
                        </option>
                      </select>
                    </div>

                    <button
                      className="ai-script-button"
                      onClick={
                        generateStarterScript
                      }
                      disabled={
                        isGeneratingScript
                      }
                    >
                      {isGeneratingScript
                        ? 'Preparing AI script...'
                        : '? Generate / Refine with AI'}
                    </button>
                  </div>
                </div>

                <div className="production-actions">
                  <button
                    className="secondary-button"
                    onClick={() =>
                      setPresenterStage(2)
                    }
                  >
                    Back
                  </button>

                  <button
                    className="primary-button"
                    disabled={
                      !script.trim()
                    }
                    onClick={() =>
                      setPresenterStage(4)
                    }
                  >
                    Continue to Production ?
                  </button>
                </div>
              </>
            )}

            {presenterStage === 4 && !generationStarted && (
              <>
                <div className="presenter-panel-heading">
                  <h2>Production settings</h2>

                  <p>
                    Configure how DiraFlow should compose
                    the final presentation.
                  </p>
                </div>

                <div className="production-grid">
                        {' · '}
                  <label className="production-option">
                    <span className="production-option-label">
                      Programme content duration (minutes)
                    </span>
                    <select
                      value={programmeDurationMinutes}
                      onChange={(event) =>
                        setProgrammeDurationMinutes(Number(event.target.value))
                      }
                    >
                      {Array.from({ length: 45 }, (_, index) => index + 1).map(
                        (duration) => (
                          <option key={duration} value={duration}>
                            {duration} minutes
                          </option>
                        )
                      )}
                    </select>
                  </label>
                  <div className="production-option commercial-ad-selector">
                    <span className="production-option-label">
                      Approved advertisement videos (optional)
                    </span>
                    {renderCommercialAssetPicker()}
                  </div>
                  <div className="production-option">
                    <span className="production-option-label">
                      Delivery format
                    </span>

                    <div className="production-choice-group">
                      <button
                        className={`production-choice ${
                          productionMode === 'VIDEO'
                            ? 'selected'
                            : ''
                        }`}
                        onClick={() =>
                          setProductionMode(
                            'VIDEO'
                          )
                        }
                      >
                        <strong>
                          Video
                        </strong>

                        <span>
                          Presenter + voice + visual
                        </span>
                      </button>

                      <button
                        className={`production-choice ${
                          productionMode ===
                          'AUDIO'
                            ? 'selected'
                            : ''
                        }`}
                        onClick={() =>
                          setProductionMode(
                            'AUDIO'
                          )
                        }
                      >
                        <strong>
                          Audio Only
                        </strong>

                        <span>
                          Voice presentation
                        </span>
                      </button>
                    </div>
                  </div>

                  <div className="production-option">
                    <span className="production-option-label">
                      Aspect ratio
                    </span>

                    <select
                      value={aspectRatio}
                      onChange={(event) =>
                        setAspectRatio(
                          event.target.value
                        )
                      }
                    >
                      <option value="16:9">
                        16:9 | Landscape
                      </option>

                      <option value="9:16">
                        9:16 | Vertical
                      </option>

                      <option value="1:1">
                        1:1 | Square
                      </option>
                    </select>
                  </div>

                  <div className="production-option">
                    <span className="production-option-label">
                      Background
                    </span>

                    <select
                      value={background}
                      onChange={(event) =>
                        setBackground(
                          event.target.value
                        )
                      }
                    >
                      <option>
                        DiraFlow Professional
                      </option>

                      <option>
                        Executive Studio
                      </option>

                      <option>
                        News Studio
                      </option>

                      <option>
                        Clean Corporate
                      </option>

                      <option>
                        Custom Brand Background
                      </option>
                    </select>
                  </div>

                  <div className="production-option">
                    <span className="production-option-label">
                      Captions
                    </span>

                    <div className="production-choice-group">
                      <button
                        className={`production-choice ${
                          captions
                            ? 'selected'
                            : ''
                        }`}
                        onClick={() =>
                          setCaptions(true)
                        }
                      >
                        <strong>
                          Enabled
                        </strong>

                        <span>
                          Include captions
                        </span>
                      </button>

                      <button
                        className={`production-choice ${
                          !captions
                            ? 'selected'
                            : ''
                        }`}
                        onClick={() =>
                          setCaptions(false)
                        }
                      >
                        <strong>
                          Disabled
                        </strong>

                        <span>
                          No captions
                        </span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="production-runtime-summary" aria-live="polite">
                  <p>
                    Programme content: <strong>{formatRuntime(estimatedProgrammeSeconds)}</strong>
                  </p>
                  <p>
                    Selected advertisements: <strong>{selectedCommercialAssets.length}</strong>
                    {' · runtime '}
                    <strong>{formatRuntime(estimatedCommercialSeconds)}</strong>
                  </p>
                  {selectedCommercialAssets.length > 0 && (
                    <ul className="commercial-ad-selected-list">
                      {selectedCommercialAssets.map((asset) => (
                        <li key={asset.id}>
                          <strong>{asset.contentTitle}</strong>
                          {' · '}
                          {asset.originalFilename}
                          {' · actual duration '}
                          {formatRuntime(asset.sourceDurationSeconds)}
                        </li>
                      ))}
                    </ul>
                  )}
                  {commercialAssetsLoading && (
                    <p role="status">Verifying selected advertisement files…</p>
                  )}
                  {commercialAssetsError && (
                    <p className="commercial-ad-error" role="alert">
                      {commercialAssetsError}
                    </p>
                  )}
                  {commercialAssetIds.length === 0 && (
                    <p>No advertisements selected; the programme will render without commercial breaks.</p>
                  )}
                  <p>
                    Estimated final runtime: <strong>{formatRuntime(estimatedFinalRuntimeSeconds)}</strong>
                  </p>
                  <span>
                    Advertisements are inserted between programme scenes and added on top of programme duration.
                  </span>
                </div>

                <div className="production-actions">
                  <button
                    className="secondary-button"
                    onClick={() =>
                      setPresenterStage(3)
                    }
                  >
                    Back
                  </button>

                  <button
                    className="primary-button"
                    disabled={!presenterReady}
                    onClick={() =>
                      setGenerationStarted(
                        true
                      )
                    }
                  >
                    Preview Presentation ?
                  </button>
                </div>
              </>
            )}

            {presenterStage === 4 && generationStarted && (
              <>
                <div className="presenter-panel-heading">
                  <h2>Production preview</h2>

                  <p>
                    Review the presentation configuration
                    before the generation service is invoked.
                  </p>
                </div>

                <div className="presenter-preview">
                  <div className="preview-stage">
                    <div className="preview-presenter">
                      {selectedPresenter.initials}
                    </div>

                    <div className="preview-overlay">
                      <div className="preview-title">
                        <strong>
                          {selectedPresenter.name}
                        </strong>

                        <span>
                          {selectedVoice.name} | Programme{' '}
                          {formatRuntime(estimatedProgrammeSeconds)} + ads{' '}
                          {formatRuntime(estimatedCommercialSeconds)} ={' '}
                          {formatRuntime(estimatedFinalRuntimeSeconds)}
                        </span>
                      </div>

                      <span className="preview-format">
                        {productionMode} |{' '}
                        {aspectRatio}
                      </span>
                    </div>
                  </div>

                  <div className="preview-checklist">
                    <h3>
                      Production checklist
                    </h3>

                    <div className="preview-check">
                      <span className="preview-check-mark">&#10003;</span>

                      <div>
                        <strong>
                          Presenter selected
                        </strong>

                        <span>
                          {selectedPresenter.name}
                        </span>
                      </div>
                    </div>

                    <div className="preview-check">
                      <span className="preview-check-mark">&#10003;</span>

                      <div>
                        <strong>
                          Voice selected
                        </strong>

                        <span>
                          {selectedVoice.name}
                        </span>
                      </div>
                    </div>

                    <div className="preview-check">
                      <span className="preview-check-mark">&#10003;</span>

                      <div>
                        <strong>
                          Script ready
                        </strong>

                        <span>
                          {formatRuntime(estimatedProgrammeSeconds)} programme content
                        </span>
                      </div>
                    </div>

                    <div className="preview-check">
                      <span className="preview-check-mark">&#10003;</span>
                      <div>
                        <strong>Estimated final runtime</strong>
                        <span>
                          {formatRuntime(estimatedProgrammeSeconds)} programme +{' '}
                          {formatRuntime(estimatedCommercialSeconds)} commercials ={' '}
                          {formatRuntime(estimatedFinalRuntimeSeconds)}
                        </span>
                      </div>
                    </div>

                    <div className="preview-check">
                      <span className="preview-check-mark">&#10003;</span>

                      <div>
                        <strong>
                          Production configured
                        </strong>

                        <span>
                          {background}
                        </span>
                      </div>
                    </div>

                    <button
                      className="generate-button"
                      onClick={handleStartVideoRender} disabled={isSubmittingRender}
                    >
                      Generate Presentation
                    </button>
                    {(renderJob || renderError) && (
                      <div className="render-status-panel">
                        <h3>Video render status</h3>
                        {renderJob && (
                          <>
                            <p>Status: <strong>{renderJob.status}</strong></p>
                            {Number.isFinite(Number(renderJob.finalDurationSeconds)) && (
                              <p>
                                Programme {formatRuntime(renderJob.programmeDurationSeconds)} + commercials{' '}
                                {formatRuntime(renderJob.commercialDurationSeconds)} = final runtime{' '}
                                {formatRuntime(renderJob.finalDurationSeconds)}
                              </p>
                            )}
                            <p>{renderJob.completedSegments || 0} of {renderJob.totalSegments || 0} segments completed</p>
                            <div role="progressbar" aria-valuenow={renderProgress} aria-valuemin={0} aria-valuemax={100} style={{ height: '10px', background: '#dce3eb', borderRadius: '8px', overflow: 'hidden' }}>
                              <div style={{ width: `${renderProgress}%`, height: '100%', background: '#2563eb', transition: 'width 0.3s ease' }} />
                            </div>
                            <p>{Math.round(renderProgress)}% complete</p>
                          </>
                        )}
                        {renderError && <p role="alert">{renderError}</p>}
                        {renderJob?.status === 'COMPLETED' && (
                          <p>Video completed and registered in the Media Library. {renderJob.outputMediaAssetId ? `Media asset: ${renderJob.outputMediaAssetId}` : ''}</p>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="production-actions">
                  <button
                    className="secondary-button"
                    onClick={() =>
                      setGenerationStarted(
                        false
                      )
                    }
                  >
                    Back to Editing
                  </button>

                  <span className="presenter-footer-note">
                    Generation endpoint will be connected
                    after the production data model and
                    media provider adapter are implemented.
                  </span>
                </div>
              </>
            )}
          </div>

          <aside className="presenter-summary-panel">
            <div className="presenter-summary-heading">
              <h3>Production summary</h3>

              <span className="ready-badge">
                {presenterReady
                  ? 'Ready'
                  : 'Building'}
              </span>
            </div>

            <div className="summary-preview">
              <div className="summary-presenter">
                {selectedPresenter.initials}
              </div>
            </div>

            <div className="summary-list">
              <div className="summary-row">
                <span>Presenter</span>

                <strong>
                  {selectedPresenter.name}
                </strong>
              </div>

              <div className="summary-row">
                <span>Voice</span>

                <strong>
                  {selectedVoice.name}
                </strong>
              </div>

              <div className="summary-row">
                <span>Objective</span>

                <strong>
                  {scriptObjective}
                </strong>
              </div>

              <div className="summary-row">
                <span>Duration</span>

                <strong>
                  {estimatedDuration}
                </strong>
              </div>

              <div className="summary-row">
                <span>Format</span>

                <strong>
                  {productionMode}
                </strong>
              </div>

              <div className="summary-row">
                <span>Aspect</span>

                <strong>
                  {aspectRatio}
                </strong>
              </div>
            </div>

            <div className="production-ready-box">
              <strong>
                Production configuration
              </strong>

              <span>
                Presenter, voice, script and visual
                settings are assembled into a single
                production specification.
              </span>
            </div>

            {presenterStage !== 4 && (
              <button
                className="generate-button"
                onClick={() =>
                  setPresenterStage(
                    presenterStage + 1
                  )
                }
              >
                Continue
              </button>
            )}

            <p className="presenter-footer-note">
              DiraFlow MediaAI production pipeline
            </p>
          </aside>
        </div>
      </section>
    )
  }

  const renderContentCenter = (approvalOnly = false) => {
    const visibleContent = approvalOnly
      ? filteredContent.filter(item => item.status === 'APPROVED' && ['SCRIPT', 'VIDEO'].includes(item.type))
      : filteredContent
    const visibleSelectedContent = approvalOnly && selectedContent && !visibleContent.some(item => item.id === selectedContent.id)
      ? null
      : selectedContent
    return (
    <section className="workspace-page">
      <div className="page-heading-row">
        <div>
          <p className="eyebrow">
            CONTENT COMMAND CENTER
          </p>

          <h1>{approvalOnly ? 'Production Approval' : 'Content'}</h1>

          <p className="page-description">
            {approvalOnly ? 'Review approved scripts and videos for production.' : 'Manage the complete content lifecycle from draft to publication.'}
          </p>
        </div>

        {canCreateContent && (
        <button
          className="primary-button"
          onClick={() =>
            handleNavigation('Create')
          }
        >
          <span>+</span>
          Create Content
        </button>
        )}
      </div>

      <section className="metric-grid">
        <MetricCard
          label="Total"
          value={statistics.total}
          icon="ALL"
        />

        <MetricCard
          label="Draft"
          value={statistics.drafts}
          icon="DR"
        />

        <MetricCard
          label="In Review"
          value={statistics.inReview}
          icon="RV"
        />

        <MetricCard
          label="Approved"
          value={statistics.approved}
          icon="VIDEO"
        />

        <MetricCard
          label="Published"
          value={statistics.published}
          icon="PB"
        />
      </section>

      <div className="content-toolbar">
        <div className="search-box">
          <span>&#8981;</span>

          <input
            value={searchTerm}
            onChange={(event) =>
              setSearchTerm(event.target.value)
            }
            placeholder="Search content..."
          />
        </div>

        <select
          className="filter-select"
          value={statusFilter}
          onChange={(event) =>
            setStatusFilter(event.target.value)
          }
        >
          {statusFilters.map((status) => (
            <option
              key={status}
              value={status}
            >
              {status === 'ALL'
                ? 'All statuses'
                : statusLabels[status]}
            </option>
          ))}
        </select>

        <select
          className="filter-select"
          value={typeFilter}
          onChange={(event) =>
            setTypeFilter(event.target.value)
          }
        >
          <option value="ALL">
            All types
          </option>

          {contentTypes.map((type) => (
            <option
              key={type}
              value={type}
            >
              {formatType(type)}
            </option>
          ))}
        </select>

        <button
          className="refresh-button"
          onClick={loadContent}
          disabled={contentLoading}
          title="Refresh content"
        >
          ?
        </button>
      </div>

      {contentError && (
        <div className="content-error">
          <div>
            <strong>
              Content operation notice
            </strong>

            <span>{contentError}</span>
          </div>

          <button
            className="secondary-button"
            onClick={loadContent}
          >
            Refresh content list
          </button>
        </div>
      )}

      <div className="content-command-layout">
        <div className="content-table-panel">
          <div className="panel-heading">
            <div>
              <h2>Content Library</h2>

              <p>
                {visibleContent.length} content
                {visibleContent.length === 1
                  ? ''
                  : 's'} shown
              </p>
            </div>
          </div>

          {contentLoading ? (
            <div className="table-state">
              <div className="loading-spinner" />
              <span>
                Loading content...
              </span>
            </div>
          ) : visibleContent.length === 0 ? (
            <div className="table-state">
              <div className="empty-icon">CD</div>

              <h3>
                {content.length === 0
                  ? 'No content created yet'
                  : 'No matching content'}
              </h3>

              <p>
                {content.length === 0
                  ? 'Create your first content asset to begin the production lifecycle.'
                  : 'Try adjusting your search or filters.'}
              </p>

              {content.length === 0 && canCreateContent && (
                <button
                  className="primary-button"
                  onClick={() =>
                    handleNavigation('Create')
                  }
                >
                  <span>+</span>
                  Create Content
                </button>
              )}
            </div>
          ) : (
            <div className="content-table-wrapper">
              <table className="content-table">
                <thead>
                  <tr>
                    <th>Content</th>
                    <th>Type</th>
                    <th>Status</th>
                    <th>Created by</th>
                    <th>Updated</th>
                    <th />
                  </tr>
                </thead>

                <tbody>
                  {visibleContent.map(
                    (item) => (
                      <tr
                        key={item.id}
                        className={
                          selectedContent?.id ===
                          item.id
                            ? 'selected-row'
                            : ''
                        }
                        onClick={() =>
                          setSelectedContent(
                            item
                          )
                        }
                      >
                        <td>
                          <div className="content-title-cell">
                            <strong>
                              {item.title}
                            </strong>

                            <span>
                              {item.description ||
                                'No description'}
                            </span>
                          </div>
                        </td>

                        <td>
                          <TypeBadge
                            type={item.type}
                          />
                        </td>

                        <td>
                          <StatusBadge
                            status={item.status}
                          />
                        </td>

                        <td>
                          <div className="creator-cell">
                            <div className="mini-avatar">
                              {(
                                item.createdBy
                                  ?.firstName?.[0] ||
                                'U'
                              ).toUpperCase()}
                              {(
                                item.createdBy
                                  ?.lastName?.[0] ||
                                ''
                              ).toUpperCase()}
                            </div>

                            <span>
                              {item.createdBy
                                ? `${item.createdBy.firstName} ${item.createdBy.lastName}`
                                : 'Unknown'}
                            </span>
                          </div>
                        </td>

                        <td className="date-cell">
                          {formatDate(
                            item.updatedAt
                          )}
                        </td>

                        <td>
                          <button
                            className="row-open-button"
                            onClick={(event) => {
                              event.stopPropagation()
                              setSelectedContent(
                                item
                              )
                            }}
                          >
                            View
                          </button>
                        </td>
                      </tr>
                    )
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <ContentDetailPanel
          content={visibleSelectedContent}
          currentUser={currentUser}
          selectedOrganizationId={selectedOrganizationId}
          selectedWorkspaceId={selectedWorkspaceId}
          contextPermissions={scopedContentPermissions}
          productionStatus={productionStatus}
          productionStatusLoading={productionStatusLoading}
          isSendingToProduction={
            productionSubmittingContentId === selectedContent?.id
          }
          productionDurationMinutes={programmeDurationMinutes}
          onProductionDurationChange={setProgrammeDurationMinutes}
          productionCommercialAssets={selectedCommercialAssets}
          productionCommercialAssetIds={commercialAssetIds}
          commercialAssetsLoading={commercialAssetsLoading}
          commercialAssetsError={commercialAssetsError}
          onClose={() =>
            setSelectedContent(null)
          }
          onAction={performContentAction}
        />
      </div>
    </section>
  )
  }

  const renderDistributionWorkspace = () => {
    const eligibleContent = content.filter(
      (item) => item.status === 'APPROVED'
    )

    const platformOptions = [
      'LinkedIn',
      'Facebook',
      'Instagram',
      'YouTube',
      'TikTok',
      'X',
      'WhatsApp Business',
    ]

    const toggleDistributionPlatform = (platform) => {
      setDistributionPlatforms((current) =>
        current.includes(platform)
          ? current.filter((item) => item !== platform)
          : [...current, platform]
      )
    }

    const validateDistributionPlan = () => {
      setDistributionError('')
      setDistributionFeedback('')

      if (distributionSubmitting) return

      if (!distributionContentId) {
        setDistributionError('Select approved content first.')
        return
      }

      const selectedContent = eligibleContent.find(
        (item) => String(item.id) === String(distributionContentId)
      )

      if (!selectedContent) {
        setDistributionError('The selected content is not approved or is no longer available. Refresh your content and try again.')
        return
      }

      if (distributionPlatforms.length === 0) {
        setDistributionError('Select at least one intended destination.')
        return
      }

      if (distributionMode === 'SCHEDULE') {
        if (!distributionDate || !distributionTime) {
          setDistributionError('Choose a future date and time for scheduled distribution.')
          return
        }

        let scheduledAt
        try {
          scheduledAt = zonedDateTimeToIso(
            distributionDate,
            distributionTime,
            distributionTimezone
          )
        } catch (error) {
          setDistributionError(error.message || 'Unable to interpret the selected timezone.')
          return
        }

        if (new Date(scheduledAt) <= new Date()) {
          setDistributionError('The scheduled date and time must be in the future.')
          return
        }

        const repeatCount = Number(distributionRepeatCount)
        if (!Number.isInteger(repeatCount) || repeatCount < 1 || repeatCount > 30) {
          setDistributionError('Number of publications must be a whole number between 1 and 30.')
          return
        }
      }

      const platformIds = {
        'LinkedIn': 'linkedin',
        'Facebook': 'facebook',
        'Instagram': 'instagram',
        'YouTube': 'youtube',
        'TikTok': 'tiktok',
        'X': 'x',
        'WhatsApp Business': 'whatsapp_business',
      }

      const mappedPlatforms = distributionPlatforms.map(
        (platform) => platformIds[platform]
      )

      if (mappedPlatforms.some((platform) => !platform)) {
        setDistributionError('One or more selected destinations could not be mapped to a supported platform identifier.')
        return
      }

      setDistributionFeedback(
        'Validation passed. Your plan has not been queued or published.'
      )
    }

    const submitDistributionPlan = async (event) => {
      event.preventDefault()
      if (distributionSubmitting) return

      setDistributionFeedback('')
      setDistributionError('')

      if (!distributionContentId) {
        setDistributionError('Select approved content first.')
        return
      }

      const selectedContent = eligibleContent.find(
        (item) => String(item.id) === String(distributionContentId)
      )

      if (!selectedContent) {
        setDistributionError('The selected content is not approved or is no longer available. Refresh your content and try again.')
        return
      }

      if (distributionPlatforms.length === 0) {
        setDistributionError('Select at least one intended destination.')
        return
      }

      let scheduledAt
      let repeatInterval = 'NONE'
      let repeatCount = 1

      if (distributionMode === 'SCHEDULE') {
        if (!distributionDate || !distributionTime) {
          setDistributionError('Choose a future date and time for scheduled distribution.')
          return
        }

        try {
          scheduledAt = zonedDateTimeToIso(
            distributionDate,
            distributionTime,
            distributionTimezone
          )
        } catch (error) {
          setDistributionError(error.message || 'Unable to interpret the selected timezone.')
          return
        }

        if (new Date(scheduledAt) <= new Date()) {
          setDistributionError('The scheduled date and time must be in the future.')
          return
        }

        repeatInterval = distributionRepeatInterval
        repeatCount = Number(distributionRepeatCount)

        if (!Number.isInteger(repeatCount) || repeatCount < 1 || repeatCount > 30) {
          setDistributionError('Number of publications must be a whole number between 1 and 30.')
          return
        }

        if (repeatInterval === 'NONE') {
          repeatCount = 1
        }
      }

      const platformIds = {
        'LinkedIn': 'linkedin',
        'Facebook': 'facebook',
        'Instagram': 'instagram',
        'YouTube': 'youtube',
        'TikTok': 'tiktok',
        'X': 'x',
        'WhatsApp Business': 'whatsapp_business',
      }

      const payload = {
        contentId: distributionContentId,
        platforms: distributionPlatforms.map((platform) => platformIds[platform]),
        timezone: distributionTimezone,
        repeatInterval,
        repeatCount,
        ...(scheduledAt ? { scheduledAt } : {}),
      }

      if (payload.platforms.some((platform) => !platform)) {
        setDistributionError('One or more selected destinations could not be mapped to a supported platform identifier.')
        return
      }

      setDistributionSubmitting(true)

      try {
        const response = await apiRequest('/api/distribution', {
          method: 'POST',
          body: JSON.stringify(payload),
        })

        if (!response?.success || !response?.data) {
          throw new Error(response?.message || 'The server did not confirm that the plan was queued.')
        }

        setDistributionFeedback(
          'Plan queued in DiraFlow. External publishing is not connected, so no social post has been published.'
        )

        await loadDistributionPlans()
      } catch (error) {
        setDistributionError(
          error.message || 'Unable to queue this distribution plan. Please try again.'
        )
      } finally {
        setDistributionSubmitting(false)
      }
    }
    return (
      <>
      <section className="workspace-page distribution-workspace">
        <div className="workspace-heading">
          <p className="eyebrow">DIRAFLOW MEDIAAI &#8226; DISTRIBUTION</p>
          <h1>Distribution Agent</h1>
          <p>
            Prepare approved content for immediate or scheduled distribution across your selected channels.
          </p>
        </div>

        <div className="distribution-status-note" role="status">
          <strong>Queue connected &#8212; external publishing not connected</strong>
          <span>
            Plans can be saved to the DiraFlow queue. Publishing to external platforms requires authorised integrations and is not performed by this form.
          </span>
        </div>

        <form className="distribution-form" onSubmit={submitDistributionPlan}>
          <div className="distribution-section">
            <h2>1. Select content</h2>
            <label htmlFor="distribution-content">Approved content</label>
            <select
              id="distribution-content"
              value={distributionContentId}
              onChange={(event) => setDistributionContentId(event.target.value)}
              required
            >
              <option value="">Choose approved content</option>
              {eligibleContent.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title} &#8226; {item.status}
                </option>
              ))}
            </select>
            {eligibleContent.length === 0 && (
              <p className="distribution-help">
                No approved content is available. Submit content for review and approval in Projects first.
              </p>
            )}
          </div>

          <div className="distribution-section">
            <h2>2. Choose publication timing</h2>
            <div className="distribution-mode-options">
              <label className={distributionMode === 'NOW' ? 'distribution-mode selected' : 'distribution-mode'}>
                <input
                  type="radio"
                  name="distribution-mode"
                  value="NOW"
                  checked={distributionMode === 'NOW'}
                  onChange={() => setDistributionMode('NOW')}
                />
                <span>
                  <strong>Publish immediately</strong>
                  <small>Prepare the content for immediate distribution.</small>
                </span>
              </label>
              <label className={distributionMode === 'SCHEDULE' ? 'distribution-mode selected' : 'distribution-mode'}>
                <input
                  type="radio"
                  name="distribution-mode"
                  value="SCHEDULE"
                  checked={distributionMode === 'SCHEDULE'}
                  onChange={() => setDistributionMode('SCHEDULE')}
                />
                <span>
                  <strong>Schedule for later</strong>
                  <small>Choose a future date, time, and repeat pattern.</small>
                </span>
              </label>
            </div>

            {distributionMode === 'SCHEDULE' && (
              <>
                <div className="distribution-fields">
                  <div>
                    <label htmlFor="distribution-date">Publication date</label>
                    <input
                      id="distribution-date"
                      type="date"
                      min={new Date().toLocaleDateString('en-CA')}
                      value={distributionDate}
                      onChange={(event) => setDistributionDate(event.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="distribution-time">Publication time</label>
                    <input
                      id="distribution-time"
                      type="time"
                      value={distributionTime}
                      onChange={(event) => setDistributionTime(event.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="distribution-timezone">Timezone</label>
                    <select
                      id="distribution-timezone"
                      value={distributionTimezone}
                      onChange={(event) => setDistributionTimezone(event.target.value)}
                    >
                      <option value="Africa/Lagos">Africa/Lagos (WAT)</option>
                      <option value="Europe/London">Europe/London</option>
                      <option value="America/New_York">America/New_York</option>
                      <option value="America/Chicago">America/Chicago</option>
                      <option value="America/Toronto">America/Toronto</option>
                      <option value="Europe/Paris">Europe/Paris</option>
                      <option value="UTC">UTC</option>
                    </select>
                  </div>
                </div>

                <div className="distribution-fields">
                  <div>
                    <label htmlFor="distribution-repeat-interval">Repeat interval</label>
                    <select
                      id="distribution-repeat-interval"
                      value={distributionRepeatInterval}
                      onChange={(event) => setDistributionRepeatInterval(event.target.value)}
                    >
                      <option value="NONE">Do not repeat</option>
                      <option value="DAY">Every day</option>
                      <option value="WEEK">Every week</option>
                      <option value="MONTH">Every month</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="distribution-repeat-count">Number of publications</label>
                    <input
                      id="distribution-repeat-count"
                      type="number"
                      min="1"
                      max="30"
                      value={distributionRepeatCount}
                      onChange={(event) => setDistributionRepeatCount(event.target.value)}
                      disabled={distributionRepeatInterval === 'NONE'}
                    />
                  </div>
                </div>
                <p className="distribution-help">
                  Recurring occurrences are stored as queued deliveries. External publishing remains disconnected.
                </p>
              </>
            )}
          </div>

          <div className="distribution-section">
            <h2>3. Select destinations</h2>
            <p className="distribution-help">
              Select the platforms you intend to use. Each requires an authorised connection before publishing can work.
            </p>
            <div className="distribution-platform-grid">
              {platformOptions.map((platform) => (
                <label key={platform} className="distribution-platform-option">
                  <input
                    type="checkbox"
                    checked={distributionPlatforms.includes(platform)}
                    onChange={() => toggleDistributionPlatform(platform)}
                  />
                  <span>{platform}</span>
                  <small>Not connected</small>
                </label>
              ))}
            </div>
          </div>

          {distributionError && (
            <p className="distribution-feedback error" role="alert">{distributionError}</p>
          )}
          {distributionFeedback && (
            <p className="distribution-feedback success" role="status">{distributionFeedback}</p>
          )}

          <div className="distribution-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={validateDistributionPlan}
              disabled={distributionSubmitting}
            >
              Validate distribution plan
            </button>
            <button
              type="submit"
              className="primary-button"
              disabled={distributionSubmitting}
            >
              {distributionSubmitting ? 'Queuing plan...' : 'Queue distribution plan'}
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setDistributionContentId('')
                setDistributionDate('')
                setDistributionTime('09:00')
                setDistributionTimezone('Africa/Lagos')
                setDistributionRepeatInterval('WEEK')
                setDistributionRepeatCount('1')
                setDistributionPlatforms([])
                setDistributionError('')
                setDistributionFeedback('')
              }}
            >
              Clear selections
            </button>
          </div>
        </form>
      </section>
        <section className="distribution-saved-plans" aria-labelledby="distribution-saved-plans-title">
          <div className="distribution-plans-heading">
            <div>
              <h2 id="distribution-saved-plans-title">Saved distribution plans</h2>
              <p className="distribution-help">
                Review queued plans and individual destination delivery statuses. Queueing does not publish externally.
              </p>
            </div>
            <button
              type="button"
              className="secondary-button"
              onClick={loadDistributionPlans}
              disabled={distributionPlansLoading}
            >
              {distributionPlansLoading ? 'Refreshing...' : 'Refresh plans'}
            </button>
          </div>

          {distributionPlansError && (
            <p className="distribution-feedback error" role="alert">
              {distributionPlansError}
            </p>
          )}

          {distributionPlansLoading && distributionPlans.length === 0 && (
            <p className="distribution-help" role="status">Loading saved plans...</p>
          )}

          {!distributionPlansLoading && !distributionPlansError && distributionPlans.length === 0 && (
            <p className="distribution-plans-empty">
              No distribution plans found for this workspace yet. Queue an approved item above to see it here.
            </p>
          )}

          {distributionPlans.map((plan) => (
            <article className="distribution-plan-card" key={plan.id}>
              <div className="distribution-plan-heading">
                <div className="distribution-plan-title">
                  <h3>{plan.content?.title || 'Untitled content'}</h3>
                        {' · '}
                </div>
                <span className={`distribution-plan-status status-${String(plan.status || 'unknown').toLowerCase()}`}>
                  {String(plan.status || 'UNKNOWN').replaceAll('_', ' ')}
                </span>
              </div>

              <dl className="distribution-plan-details">
                <div>
                  <dt>Schedule</dt>
                  <dd>
                    {plan.scheduledAt
                      ? new Date(plan.scheduledAt).toLocaleString()
                      : 'Queued without a scheduled time'}
                  </dd>
                </div>
                <div>
                  <dt>Timezone</dt>
                  <dd>{plan.timezone || 'Not specified'}</dd>
                </div>
                <div>
                  <dt>Repeat</dt>
                  <dd>
                    {plan.repeatInterval && plan.repeatInterval !== 'NONE' ? plan.repeatInterval : 'No repeat'}
                  </dd>
                </div>
              </dl>

              <div className="distribution-deliveries">
                <h4>Destination deliveries</h4>
                {Array.isArray(plan.deliveries) && plan.deliveries.length > 0 ? (
                  <ul>
                    {plan.deliveries.map((delivery) => (
                      <li key={delivery.id}>
                        <span>
                          {String(delivery.platform || 'Unknown platform').replaceAll('_', ' ')}
{delivery.occurrenceNumber ? '#' + delivery.occurrenceNumber + ' \u00B7' : ''}                        </span>
                        <span className={`distribution-delivery-status status-${String(delivery.status || 'unknown').toLowerCase()}`}>
                          {String(delivery.status || 'UNKNOWN').replaceAll('_', ' ')}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="distribution-help">No delivery records are available for this plan.</p>
                )}
              </div>

              <p className="distribution-plan-notice">
                External publishing is not connected. Delivery status reflects the queue, not confirmation of a social post.
              </p>

              {plan.status === 'QUEUED' && (
                <div className="distribution-actions">
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => cancelDistributionPlan(plan.id)}
                    disabled={Boolean(distributionCancellingId)}
                  >
                    {distributionCancellingId === plan.id
                      ? 'Cancelling...'
                      : 'Cancel queued plan'}
                  </button>
                </div>
              )}
            </article>
          ))}
        </section>
      </>
    )
  }
  const renderMediaWorkspace = () => (
    <section className="workspace-page">
      <div className="workspace-heading">
        <p className="eyebrow">DIRAFLOW MEDIAAI</p>
        <h1>Media Library</h1>
        <p>Manage your uploaded images, audio, video and supporting documents in your current workspace.</p>
      </div>

      <section className="workspace-card">
        <h2>Upload media</h2>
        <p>Accepted formats include JPEG, PNG, WebP, GIF, MP4, WebM, MP3, MP4 audio, WAV, OGG, PDF and plain text. Maximum file size: 100 MB.</p>

        {canCreateContent ? (
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,audio/mpeg,audio/mp4,audio/wav,audio/ogg,application/pdf,text/plain"
            disabled={mediaUploading}
            onChange={handleMediaUpload}
          />
        ) : (
          <p>You do not have the content creation permission needed to upload or delete assets.</p>
        )}

        {mediaUploading && <p role="status">{mediaFeedback}</p>}
      </section>

      <section className="workspace-card" style={{ marginTop: 24 }}>
        <h2>Open an external YouTube video</h2>
        <p>
          Paste a YouTube video link to play it in Studio Theatre. The link is saved in this browser only;
          DiraFlow does not upload or download the YouTube video.
        </p>
        <form
          onSubmit={handleExternalVideoSubmit}
          style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}
        >
          <input
            type="url"
            value={externalVideoUrl}
            onChange={(event) => setExternalVideoUrl(event.target.value)}
            placeholder="https://www.youtube.com/watch?v=..."
            aria-label="YouTube video URL"
            required
            style={{ flex: '1 1 320px', minWidth: 0 }}
          />
          <button type="submit" className="primary-button">
            Open in Studio Theatre
          </button>
        </form>
      </section>

      <VideoStudio
        assets={mediaAssets}
        canCreateContent={canCreateContent}
        apiRequest={apiRequest}
        apiBaseUrl={API_BASE_URL}
        getStoredToken={getStoredToken}
        onSaved={async (savedAsset) => {
          const refreshedAssets = await loadMediaAssets()
          const assetForPreview = refreshedAssets.find(
            (asset) => asset.id === savedAsset?.id
          )

          if (!assetForPreview) {
            throw new Error(
              'The video was uploaded, but it could not be found in the refreshed Media Library.'
            )
          }

          await handleMediaPreview(assetForPreview)
        }}
      />

      {mediaError && (
        <p className="workspace-feedback" role="alert">{mediaError}</p>
      )}

      {!mediaUploading && mediaFeedback && (
        <p className="workspace-feedback" role="status">{mediaFeedback}</p>
      )}

      <section className="workspace-card" style={{ marginTop: 24 }}>
        <div className="workspace-actions" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h2>Workspace assets ({mediaAssets.length})</h2>
          <button
            type="button"
            className="secondary-button"
            disabled={mediaLoading}
            onClick={loadMediaAssets}
          >
            {mediaLoading ? 'Refreshing...' : 'Refresh library'}
          </button>
        </div>

        {mediaLoading && mediaAssets.length === 0 && <p>Loading media assets...</p>}

        {!mediaLoading && mediaAssets.length === 0 && (
          <div className="empty-state">
            <h3>Your media library is empty</h3>
            <p>Upload a supported file to start building your library.</p>
          </div>
        )}

        {mediaAssets.length > 0 && (
          <div style={{ display: 'grid', gap: 12, marginTop: 16 }}>
            {mediaAssets.map((asset) => (
              <article
                key={asset.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 12,
                  padding: 14,
                  border: '1px solid var(--border-color, #dfe4ec)',
                  borderRadius: 12,
                }}
              >
                <div style={{ minWidth: 0, flex: '1 1 240px' }}>
                  <strong style={{ overflowWrap: 'anywhere' }}>{asset.originalFilename}</strong>
                  <p style={{ margin: '6px 0', color: 'var(--text-secondary, #687386)' }}>
{(asset.originalFilename?.split('.').pop() || 'FILE').toUpperCase()} | {(Number(asset.sizeBytes) / (1024 * 1024)).toFixed(2)} MB                  </p>
                  <span>{asset.status}</span>
                  {asset.isAdvertisement && (
                    <span className="media-advertisement-badge">
                      Advertisement
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {canCreateContent &&
                    asset.mimeType?.toLowerCase().startsWith('video/') &&
                    (
                      asset.isAdvertisement ||
                      (
                        asset.status === 'AVAILABLE' &&
                        asset.contentStatus === 'APPROVED'
                      )
                    ) && (
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => handleAdvertisementClassification(asset)}
                    >
                      {asset.isAdvertisement
                        ? 'Unmark advertisement'
                        : 'Mark as advertisement'}
                    </button>
                  )}

                  {asset.status === 'AVAILABLE' && (
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => handleMediaPreview(asset)}
                    >
                      Open / Preview
                    </button>
                  )}

                  {canCreateContent && asset.status === 'AVAILABLE' &&
                    (['application/pdf', 'text/plain', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(asset.mimeType) ||
                      /\.(pdf|docx|txt)$/i.test(asset.originalFilename || '')) && (
                    <button
                      type="button"
                      className="primary-button"
                      disabled={scriptUploadLoading || processingMediaAssetId === asset.id}
                      onClick={() => handleUseMediaAssetInCreateContent(asset)}
                    >
                      {processingMediaAssetId === asset.id ? 'Processing...' : 'Use in Create Content'}
                    </button>
                  )}
                  {canCreateContent && ['AVAILABLE', 'PENDING_UPLOAD', 'FAILED'].includes(asset.status) && (
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => handleMediaDelete(asset)}
                    >
                      Delete
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

    </section>
  )

  const renderStudioTheatre = () => (
    <section className="workspace-page">
      <div className="workspace-heading">
                        {' · '}
        <h1>Studio Theatre</h1>
        <p>Review and play selected media in a dedicated demonstration workspace.</p>
      </div>

      <section className="workspace-card" style={{ marginTop: 24 }}>
        <h2>Recently Viewed and Favourites</h2>
        {(studioPreferences || []).length === 0 ? (
          <p>No persisted viewing history yet.</p>
        ) : (
          <div style={{ display: 'grid', gap: 8, marginBottom: 20 }}>
            {studioPreferences.slice(0, 12).map((preference) => (
              <div
                key={preference.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                  flexWrap: 'wrap',
                  padding: '10px 0',
                  borderBottom: '1px solid var(--border-color, #333)',
                }}
              >
                <div style={{ minWidth: 0, flex: '1 1 240px' }}>
                  <strong style={{ overflowWrap: 'anywhere' }}>
                    {preference.title || preference.externalUrl || 'Media item'}
                  </strong>
                  <p style={{ margin: '4px 0 0', fontSize: 12, opacity: 0.75 }}>
                    {preference.isFavourite ? 'Favourite' : 'Recently viewed'}
                    {Number.isFinite(Number(preference.viewCount))
                      ? ` · ${preference.viewCount} views`
                      : ''}
                  </p>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => openStudioPreference(preference)}
                  >
                    Play again
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => toggleStudioFavourite(preference.id, !preference.isFavourite)}
                  >
                    {preference.isFavourite ? 'Remove favourite' : 'Favourite'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {mediaPreview ? (
          <>
            <div
              className="workspace-actions"
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}
            >
              <div>
                <h2 style={{ overflowWrap: 'anywhere' }}>{mediaPreview.originalFilename}</h2>
                <p>{mediaPreview.mimeType || 'Media file'}</p>
              </div>
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setMediaPreview(null)
                  localStorage.removeItem('diraflow_studio_theatre_asset_id')
                  localStorage.removeItem('diraflow_studio_theatre_external_video')
                  sessionStorage.removeItem('diraflow_studio_theatre_watching_video')
                  setMediaError('')
                  setActivePage('Media')
                }}
              >
                Back to Media Library
              </button>
            </div>

            {(mediaPreview.mimeType || '').startsWith('image/') && (
              <img
                src={mediaPreview.url}
                alt={mediaPreview.originalFilename}
                style={{ display: 'block', width: '100%', maxHeight: 650, objectFit: 'contain', marginTop: 20 }}
              />
            )}

            {(mediaPreview.mimeType || '').startsWith('audio/') && (
              <div style={{ marginTop: 24 }}>
                <p>Audio playback</p>
                <audio controls preload="metadata" src={mediaPreview.url} style={{ width: '100%' }}>
                  Your browser does not support audio playback.
                </audio>
              </div>
            )}

            {mediaPreview.external && mediaPreview.mimeType === 'video/youtube' && (
              <iframe
                title={mediaPreview.originalFilename}
                src={mediaPreview.url}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                referrerPolicy="strict-origin-when-cross-origin"
                allowFullScreen
                style={{
                  display: 'block',
                  width: '100%',
                  aspectRatio: '16 / 9',
                  border: 0,
                  marginTop: 20,
                  background: '#111',
                }}
              />
            )}

            {!mediaPreview.external && (mediaPreview.mimeType || '').startsWith('video/') && (
              <video
                controls
                preload="metadata"
                src={mediaPreview.url}
                style={{ display: 'block', width: '100%', maxHeight: 650, marginTop: 20, background: '#111' }}
              >
                Your browser does not support video playback.
              </video>
            )}

            {mediaPreview.mimeType === 'application/pdf' && (
              <iframe
                title={mediaPreview.originalFilename}
                src={mediaPreview.url}
                style={{ width: '100%', height: 650, border: '1px solid var(--border-color, #dfe4ec)', marginTop: 20 }}
              />
            )}

            {!mediaPreview.external &&
             !(mediaPreview.mimeType || '').startsWith('image/') &&
             !(mediaPreview.mimeType || '').startsWith('audio/') &&
             !(mediaPreview.mimeType || '').startsWith('video/') &&
             mediaPreview.mimeType !== 'application/pdf' && (
              <p style={{ marginTop: 20 }}>
                Inline preview is not available for this file type.
              </p>
            )}

            <p style={{ marginTop: 16 }}>
              <a href={mediaPreview.externalUrl || mediaPreview.url} target="_blank" rel="noreferrer">
                Open media in a new tab
              </a>
            </p>
            <p className="workspace-feedback" role="status">
              {mediaPreview.external
                  ? 'This is an embedded external YouTube video. Playback depends on YouTube availability and the video\'s embedding permissions. DiraFlow does not store or download this video.'
                : 'Demo playback uses the selected stored asset. It does not represent AI video generation.'}
            </p>
          </>
        ) : (
          <>
            <h2>No media selected</h2>
            <p>Choose an available image, audio file, or video from the Media Library to preview it here.</p>
            <button
              type="button"
              className="primary-button"
              onClick={() => handleNavigation('Media')}
            >
              Open Media Library
            </button>
          </>
        )}
      </section>
    </section>
  )

  const renderLiveNewsWorkspace = () => (
    <section className="workspace-page">
      <div className="workspace-heading">
        <p className="eyebrow">DIRAFLOW LIVE NEWS</p>
        <h1>Live News</h1>
        <p>Verified, sourced newsroom data for the Africa/Lagos editorial schedule.</p>
      </div>

      {liveNewsLoading && <p role="status">Loading Live News workspace...</p>}
      {liveNewsError && <p className="workspace-feedback" role="alert">{liveNewsError}</p>}

      {(currentUser?.permissions?.includes('commercial.read') || currentUser?.permissions?.includes('commercial.create')) && (
        <section className="workspace-card" style={{ marginTop: 24 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <h2>Commercial Campaigns</h2>
              <p>Manage advertiser submissions, advertising policy review and final commercial approval.</p>
            </div>
            {currentUser?.permissions?.includes('commercial.read') && (
              <button type="button" className="secondary-button" onClick={loadLiveNewsCampaigns} disabled={liveNewsCampaignsLoading}>
                {liveNewsCampaignsLoading ? 'Refreshing...' : 'Refresh campaigns'}
              </button>
            )}
          </div>

          <div style={{ padding: 14, margin: '12px 0 20px', border: '1px solid var(--border-color, #ddd)', borderRadius: 8 }}>
            <strong>Advertising policy</strong>
            <ul>
              <li>Nigerian national political campaign adverts are prohibited.</li>
              <li>Religious campaign and proselytising adverts are prohibited across all religions.</li>
              <li>Policy decisions concern advert content and declared purpose, not the advertiser's identity, faith or business ownership.</li>
              <li>General commercial and other adverts require manual policy review before final approval.</li>
            </ul>
            <p>Commercial creative assets must be approved advertisement videos. Maximum commercial duration is 180 seconds per asset. No separate upload is provided here.</p>
          </div>

          {liveNewsCampaignsError && <p className="workspace-feedback" role="alert">{liveNewsCampaignsError}</p>}
          {liveNewsCampaignsFeedback && <p className="workspace-feedback" role="status">{liveNewsCampaignsFeedback}</p>}

          {currentUser?.permissions?.includes('commercial.create') && (
            <form onSubmit={submitLiveNewsCampaign} style={{ display: 'grid', gap: 12, padding: 16, border: '1px solid var(--border-color, #ddd)', borderRadius: 8 }}>
              <h3>Submit a commercial campaign</h3>

              <label>
                Advertiser name
                <input required value={liveNewsCampaignForm.advertiserName} onChange={(event) => setLiveNewsCampaignForm((current) => ({ ...current, advertiserName: event.target.value }))} />
              </label>

              <label>
                Campaign name
                <input required value={liveNewsCampaignForm.name} onChange={(event) => setLiveNewsCampaignForm((current) => ({ ...current, name: event.target.value }))} />
              </label>

              <label>
                Approved advertisement video
                <select required value={liveNewsCampaignForm.creativeAssetId} onChange={(event) => setLiveNewsCampaignForm((current) => ({ ...current, creativeAssetId: event.target.value }))}>
                  <option value="">Select an approved advertisement asset</option>
                  {liveNewsCampaignAssets.map((asset) => (
                    <option key={asset.id} value={asset.id}>
                      {asset.originalFilename}  -  {asset.contentTitle}
                    </option>
                  ))}
                </select>
              </label>

              {liveNewsCampaignAssetsLoading && <p role="status">Loading approved advertisement assets...</p>}
              {liveNewsCampaignAssetsError && <p className="workspace-feedback" role="alert">{liveNewsCampaignAssetsError}</p>}
              {!liveNewsCampaignAssetsLoading && !liveNewsCampaignAssetsError && liveNewsCampaignAssets.length === 0 && (
                <p>No approved advertisement video assets are currently available. An authorised user must register and approve an advertisement asset before campaign submission.</p>
              )}

              <label>
                Advertiser type
                <select required value={liveNewsCampaignForm.advertiserType} onChange={(event) => setLiveNewsCampaignForm((current) => ({ ...current, advertiserType: event.target.value }))}>
                  <option value="BUSINESS">Business</option>
                  <option value="ACADEMIC">Academic</option>
                  <option value="INSTITUTION">Institution</option>
                  <option value="ORGANISATION">Organisation</option>
                  <option value="BLOGGER">Blogger</option>
                  <option value="MEDIA_CONTENT_CREATOR">Media content creator</option>
                </select>
              </label>

              <label>
                Declared advertising purpose
                <textarea required rows={3} value={liveNewsCampaignForm.advertisingPurpose} onChange={(event) => setLiveNewsCampaignForm((current) => ({ ...current, advertisingPurpose: event.target.value }))} />
              </label>

              <label>
                Advert description
                <textarea required rows={3} value={liveNewsCampaignForm.advertDescription} onChange={(event) => setLiveNewsCampaignForm((current) => ({ ...current, advertDescription: event.target.value }))} />
              </label>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                <label>
                  Campaign starts
                  <input type="datetime-local" required value={liveNewsCampaignForm.startsAt} onChange={(event) => setLiveNewsCampaignForm((current) => ({ ...current, startsAt: event.target.value }))} />
                </label>
                <label>
                  Campaign ends
                  <input type="datetime-local" required value={liveNewsCampaignForm.endsAt} onChange={(event) => setLiveNewsCampaignForm((current) => ({ ...current, endsAt: event.target.value }))} />
                </label>
              </div>

              <button type="submit" className="primary-button" disabled={liveNewsCampaignSubmitting || liveNewsCampaignAssetsLoading || liveNewsCampaignAssets.length === 0}>
                {liveNewsCampaignSubmitting ? 'Submitting...' : 'Submit campaign for policy review'}
              </button>
              <p>New campaigns are submitted as pending. Submission does not grant policy approval or permission to schedule the advert.</p>
            </form>
          )}

          {currentUser?.permissions?.includes('commercial.read') && (
            <div style={{ display: 'grid', gap: 16, marginTop: 24 }}>
              <h3>Campaign register</h3>
              {liveNewsCampaignsLoading && <p role="status">Loading commercial campaigns...</p>}
              {!liveNewsCampaignsLoading && liveNewsCampaigns.length === 0 && <p>No commercial campaigns have been submitted in this workspace.</p>}

              {liveNewsCampaigns.map((campaign) => {
                const busy = Boolean(liveNewsCampaignAction['policy:' + campaign.id] || liveNewsCampaignAction['approve:' + campaign.id] || liveNewsCampaignAction['reject:' + campaign.id])
                const canPolicyReview = currentUser?.permissions?.includes('commercial.review') && campaign.policyStatus === 'PENDING'
                const canFinalDecision = currentUser?.permissions?.includes('commercial.approve') && campaign.policyStatus === 'APPROVED' && campaign.status === 'PENDING'
                const reason = liveNewsCampaignReasons['policy:' + campaign.id] || ''
                const rejectionReason = liveNewsCampaignReasons['reject:' + campaign.id] || ''
                const creative = campaign.creativeAsset

                return (
                  <article key={campaign.id} style={{ padding: 16, border: '1px solid var(--border-color, #ddd)', borderRadius: 8, display: 'grid', gap: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                      <div>
                        <h4 style={{ margin: 0 }}>{campaign.name}</h4>
                        <p style={{ margin: '4px 0' }}>Advertiser: {campaign.advertiserName}</p>
                      </div>
                      <div>
                        <strong>Commercial status: {campaign.status}</strong>
                        <p style={{ margin: '4px 0' }}>Policy status: {campaign.policyStatus}</p>
                      </div>
                    </div>

                    <p>Advertiser type: {campaign.advertiserType || 'Not classified (legacy campaign)'}</p>
                    <p>Declared purpose: {campaign.advertisingPurpose}</p>
                    <p>Advert description: {campaign.advertDescription}</p>
                    <p>Creative asset: {creative?.originalFilename || campaign.creativeAssetId || 'Not available'}</p>
                    {creative && <p>Asset status: {creative.status} | Advertisement asset: {creative.isAdvertisement ? 'Yes' : 'No'} | Type: {creative.mimeType}</p>}
                    <p>Campaign period: {campaign.startsAt ? new Date(campaign.startsAt).toLocaleString() : 'Not set'}  -  {campaign.endsAt ? new Date(campaign.endsAt).toLocaleString() : 'Not set'}</p>

                    {campaign.policyReason && <p>Policy review reason: {campaign.policyReason}</p>}
                    {campaign.policyReviewedAt && <p>Policy reviewed: {new Date(campaign.policyReviewedAt).toLocaleString()} | Reviewer ID: {campaign.policyReviewedById || 'Not available'}</p>}
                    {campaign.approvedAt && <p>Final approval: {new Date(campaign.approvedAt).toLocaleString()} | Approver ID: {campaign.approvedById || 'Not available'}</p>}


                    {canPolicyReview && (
                      <div style={{ display: 'grid', gap: 8, paddingTop: 8, borderTop: '1px solid var(--border-color, #ddd)' }}>
                        <strong>Policy review</strong>
                        <label>
                          Review reason (required)
                          <textarea rows={2} value={reason} onChange={(event) => setLiveNewsCampaignReasons((current) => ({ ...current, ['policy:' + campaign.id]: event.target.value }))} />
                        </label>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          <button type="button" className="primary-button" disabled={busy || !reason.trim()} onClick={() => reviewLiveNewsCampaignPolicy(campaign.id, 'APPROVED')}>
                            Approve policy
                          </button>
                          <button type="button" className="secondary-button" disabled={busy || !reason.trim()} onClick={() => reviewLiveNewsCampaignPolicy(campaign.id, 'BLOCKED')}>
                            Block advert
                          </button>
                        </div>
                      </div>
                    )}

                    {canFinalDecision && (
                      <div style={{ display: 'grid', gap: 8, paddingTop: 8, borderTop: '1px solid var(--border-color, #ddd)' }}>
                        <strong>Final commercial decision</strong>
                        <button type="button" className="primary-button" disabled={busy} onClick={() => approveLiveNewsCampaign(campaign.id)}>
                          Approve commercial campaign
                        </button>
                        <label>
                          Rejection reason (required)
                          <textarea rows={2} value={rejectionReason} onChange={(event) => setLiveNewsCampaignReasons((current) => ({ ...current, ['reject:' + campaign.id]: event.target.value }))} />
                        </label>
                        <button type="button" className="secondary-button" disabled={busy || !rejectionReason.trim()} onClick={() => rejectLiveNewsCampaign(campaign.id)}>
                          Reject commercial campaign
                        </button>
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          )}
        </section>
      )}
      {liveNews && (
        <>
          <section className="workspace-card">
            <h2>Next Bulletin</h2>
            {liveNews.nextEdition ? (
              <p>
                Edition {liveNews.nextEdition.editionNumber} {'\u2014'}{' '}
                {new Intl.DateTimeFormat('en-NG', {
                  timeZone: liveNews.timezone,
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }).format(new Date(liveNews.nextEdition.scheduledAt))}
              </p>
            ) : (
              <p>No scheduled edition is awaiting publication.</p>
            )}
          </section>

          <section className="workspace-card" style={{ marginTop: 24 }}>
            <h2>Today's Editions {'\u2014'} Editorial Approval</h2>
            <p>Junados prepares a fixed bulletin from approved stories. An authorised editor must approve the edition before production can proceed.</p>
            <div style={{ display: 'grid', gap: 16 }}>
              {(liveNews.editions || []).map((edition) => {
                const busy = Boolean(liveNewsEditionAction[edition.id])
                const prepared = Boolean(edition.bulletinScript && edition.storySnapshotSha256)
                const decision = edition.approvalStatus || 'PENDING'
                const canReviewLiveNews = currentUser?.permissions?.includes('content.review') === true
                const canApproveLiveNews = currentUser?.permissions?.includes('content.approve') === true

                return (
                  <article key={edition.id} style={{ padding: 16, border: '1px solid var(--border-color, #ddd)', borderRadius: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                      <strong>Edition {edition.editionNumber}</strong>
                      <strong>{edition.status} {'\u00B7'} {decision}</strong>
                    </div>
                    <p>
                      Scheduled: {new Intl.DateTimeFormat('en-NG', {
                        timeZone: liveNews.timezone,
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      }).format(new Date(edition.scheduledAt))}
                    </p>

                    <p>Editorial preparation: {prepared ? 'Bulletin prepared and fingerprinted' : 'Awaiting Junados preparation'}</p>
                    {edition.storySnapshotSha256 && (
                      <p style={{ overflowWrap: 'anywhere' }}>
                        Snapshot SHA-256: <code>{edition.storySnapshotSha256}</code>
                      </p>
                    )}
                    {edition.approvedAt && (
                      <p>Approved: {new Date(edition.approvedAt).toLocaleString()} {edition.approvedBy?.email ? `by ${edition.approvedBy.email}` : ''}</p>
                    )}
                    {edition.rejectedAt && (
                      <p>Rejected: {new Date(edition.rejectedAt).toLocaleString()} {edition.rejectedBy?.email ? `by ${edition.rejectedBy.email}` : ''}</p>
                    )}
                    {edition.approvalNote && <p>Decision note: {edition.approvalNote}</p>}

                    {prepared && (
                      <details style={{ marginTop: 12 }}>
                        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Review Junados bulletin script</summary>
                        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', padding: 12, marginTop: 10, borderRadius: 8, background: 'var(--surface-secondary, #f5f5f5)' }}>{edition.bulletinScript}</pre>
                        <p>Stories in frozen snapshot: {Array.isArray(edition.storySnapshot) ? edition.storySnapshot.length : 0}</p>
                      </details>
                    )}

                    {decision === 'PENDING' && (
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
                        {!prepared && canReviewLiveNews && (
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={busy}
                            onClick={() => runLiveNewsEditionAction(edition.id, 'PREPARE')}
                          >
                            {busy ? 'Working...' : 'Prepare with Junados'}
                          </button>
                        )}
                        {prepared && canApproveLiveNews && (
                          <button
                            type="button"
                            className="primary-button"
                            disabled={busy}
                            onClick={() => runLiveNewsEditionAction(edition.id, 'APPROVE')}
                          >
                            {busy === 'APPROVE' ? 'Submitting to Macus...' : 'Approve & Submit to Macus'}
                          </button>
                        )}
                        {prepared && canApproveLiveNews && (
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={busy}
                            onClick={() => {
                              const note = window.prompt('Reason for rejecting and returning this edition for correction:')
                              if (note !== null && note.trim()) {
                                runLiveNewsEditionAction(edition.id, 'REJECT', note.trim())
                              } else if (note !== null) {
                                window.alert('A rejection reason is required.')
                              }
                            }}
                          >
                            {busy === 'REJECT' ? 'Returning...' : 'Reject & Return for Correction'}
                          </button>
                        )}
                      </div>
                    )}

                    {decision === 'PENDING' && !canReviewLiveNews && !canApproveLiveNews && (
                      <p>Your role has read-only access to Live News. An authorised reviewer prepares bulletins, and an authorised approver makes the editorial decision.</p>
                    )}
                    {decision === 'PENDING' && prepared && canReviewLiveNews && !canApproveLiveNews && (
                      <p>Bulletin prepared. Awaiting an authorised approver to make the editorial decision.</p>
                    )}

                    {decision === 'APPROVED' && (
                      <section style={{ marginTop: 16, padding: 14, border: '1px solid var(--border-color, #ddd)', borderRadius: 8 }}>
                        <h3 style={{ marginTop: 0 }}>Macus Production</h3>
                        <p>Content: {edition.content?.title || (edition.contentId ? edition.contentId : 'Awaiting content handoff')}</p>
                        {edition.content?.status && <p>Content status: {edition.content.status}</p>}
                        {edition.videoProject && (
                          <p>Video project: {edition.videoProject.title} {'\u00B7'} {edition.videoProject.status}</p>
                        )}
                        {edition.videoRenderJob ? (
                          <>
                            <p>
                              Render status: <strong>{edition.videoRenderJob.status}</strong>
                              {edition.videoRenderJob.totalSegments > 0
                                ? ` | ${edition.videoRenderJob.completedSegments || 0}/${edition.videoRenderJob.totalSegments} segments completed`
                                : ''}
                            </p>
                            <p>Attempts: {edition.videoRenderJob.attemptCount}/{edition.videoRenderJob.maxAttempts}</p>
                            <p>
                              Editorial duration: {edition.videoRenderJob.programmeDurationSeconds ?? edition.programmeDurationSeconds ?? 'N/A'} seconds
                              {' | '}Commercials: {edition.videoRenderJob.commercialDurationSeconds ?? edition.actualCommercialDurationSeconds ?? 'N/A'} seconds
                              {' | '}Final duration: {edition.videoRenderJob.finalDurationSeconds ?? 'N/A'} seconds
                            </p>
                            {edition.videoRenderJob.startedAt && <p>Render started: {new Date(edition.videoRenderJob.startedAt).toLocaleString()}</p>}
                            {edition.videoRenderJob.completedAt && <p>Render completed: {new Date(edition.videoRenderJob.completedAt).toLocaleString()}</p>}
                            {edition.videoRenderJob.errorCode && (
                              <p style={{ color: 'var(--danger-color, #b42318)' }}>
                                Production error: {edition.videoRenderJob.errorCode}
                                {edition.videoRenderJob.errorMessage && <> | {edition.videoRenderJob.errorMessage}</>}
                              </p>
                            )}
                            {edition.videoRenderJob.outputMediaAsset && (
                              <p>
                                Output asset: {edition.videoRenderJob.outputMediaAsset.originalFilename}
                                {' · '}{edition.videoRenderJob.outputMediaAsset.status}
                                {' · ID: '}{edition.videoRenderJob.outputMediaAsset.id}
                              </p>
                            )}
                            {edition.videoRenderJob.status === 'COMPLETED' &&
                              edition.videoRenderJob.outputMediaAsset?.status === 'AVAILABLE' ? (
                              <p style={{ color: 'var(--success-color, #16803c)', fontWeight: 600 }}>
                                Macus production completed. Final media asset is registered and available.
                              </p>
                            ) : edition.videoRenderJob.status === 'COMPLETED' ? (
                              <p>Render completed, but the final media asset is not yet confirmed as available.</p>
                            ) : null}
                          </>
                        ) : (
                          <p>{edition.videoProject ? 'Video project created; awaiting render job details.' : 'Approved edition is awaiting Macus production handoff.'}</p>
                        )}
                        {edition.bulletinMediaAsset && (
                          <p>
                            Bulletin media: {edition.bulletinMediaAsset.originalFilename}
                            {' · '}{edition.bulletinMediaAsset.status}
                            {' · ID: '}{edition.bulletinMediaAsset.id}
                          </p>
                        )}
                        {edition.errorCode && (
                          <p style={{ color: 'var(--danger-color, #b42318)' }}>
                            Edition status: {edition.errorCode}
                            {edition.errorMessage ? ` · ${edition.errorMessage}` : ''}
                          </p>
                        )}
                      </section>
                    )}
                    {decision === 'REJECTED' && (
                      <p style={{ marginTop: 12 }}>This edition has been rejected and cannot proceed to production.</p>
                    )}
                  </article>
                )
              })}
              {(liveNews.editions || []).length === 0 && <p>No editions are currently scheduled.</p>}
            </div>
          </section>
          <section className="workspace-card" style={{ marginTop: 24 }}>
            <h2>News Sources</h2>
            <form onSubmit={addLiveNewsSource} style={{ display: 'grid', gap: 10, marginBottom: 20 }}>
              <input
                value={liveNewsSourceForm.name}
                onChange={(event) => setLiveNewsSourceForm((current) => ({ ...current, name: event.target.value }))}
                placeholder="Source name"
                required
              />
              <input
                type="url"
                value={liveNewsSourceForm.sourceUrl}
                onChange={(event) => setLiveNewsSourceForm((current) => ({ ...current, sourceUrl: event.target.value }))}
                placeholder="https://source.example/"
                required
              />
              <input
                type="url"
                value={liveNewsSourceForm.feedUrl}
                onChange={(event) => setLiveNewsSourceForm((current) => ({ ...current, feedUrl: event.target.value }))}
                placeholder="Authorised RSS/Atom feed URL"
              />
              <select
                value={liveNewsSourceForm.sourceType}
                onChange={(event) => setLiveNewsSourceForm((current) => ({ ...current, sourceType: event.target.value }))}
              >
                <option value="INTERNATIONAL">International</option>
                <option value="NATIONAL">National</option>
                <option value="AFRICAN">African</option>
                <option value="REGIONAL">Regional</option>
                <option value="OFFICIAL">Official</option>
              </select>
              <button type="submit" className="primary-button">Add authorised source</button>
            </form>
            {(liveNews.sources || []).length === 0 ? (
              <p>No authorised news sources are connected.</p>
            ) : (
              liveNews.sources.map((source) => (
                <article key={source.id} style={{ marginBottom: 16, padding: 14, border: '1px solid var(--border-color, #ddd)', borderRadius: 8 }}>
                  <strong>{source.name}</strong>
                  <p><a href={source.sourceUrl} target="_blank" rel="noreferrer">Open source</a></p>

                  <div style={{ marginBottom: 10 }}>
                    <p>Source status: {source.isActive ? 'Active' : 'Inactive'}</p>
                    <p>Automatic polling: {source.pollingEnabled ? 'Enabled' : 'Disabled'}</p>
                    <p>Poll interval: {source.pollIntervalSeconds ? `${source.pollIntervalSeconds} seconds` : 'Not configured'}</p>
                    <p>Last poll: {source.lastPolledAt ? new Date(source.lastPolledAt).toLocaleString() : 'No recorded poll'}</p>
                    <p>Next poll: {source.nextPollAt ? new Date(source.nextPollAt).toLocaleString() : 'Not scheduled'}</p>
                  </div>

                  {source.lastPollError && (
                    <p role="alert">Last automatic polling error: {source.lastPollError}</p>
                  )}

                  {liveNewsSourceErrors[source.id] && (
                    <p role="alert">Manual ingestion error: {liveNewsSourceErrors[source.id]}</p>
                  )}

                  {liveNewsIngestionResults[source.id] && (
                    <div style={{ marginBottom: 10 }}>
                      <strong>Latest manual ingestion (this session)</strong>
                      <p>Completed: {new Date(liveNewsIngestionResults[source.id].completedAt).toLocaleString()}</p>
                      <p>Feed items detected: {liveNewsIngestionResults[source.id].feedItems}</p>
                      <p>New stories added: {liveNewsIngestionResults[source.id].ingested}</p>
                      <p>Duplicates skipped: {liveNewsIngestionResults[source.id].deduplicated}</p>
                    </div>
                  )}

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {source.feedUrl && (
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={Boolean(liveNewsIngestingSources[source.id])}
                        onClick={() => ingestLiveNewsSource(source.id)}
                      >
                        {liveNewsIngestingSources[source.id] ? 'Ingesting...' : 'Ingest now'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => configureLiveNewsSource(source, !source.pollingEnabled)}
                    >
                      {source.pollingEnabled ? 'Disable polling' : 'Enable polling'}
                    </button>
                  </div>
                </article>
              ))
            )}
          </section>

          <section className="workspace-card" style={{ marginTop: 24 }}>
            <h2>Story Review</h2>
            {(liveNews.stories || []).length === 0 ? (
              <p>No discovered stories. Stories will appear only after authorised source ingestion.</p>
            ) : (
              liveNews.stories.map((story) => (
                <article key={story.id} style={{ marginBottom: 16 }}>
                  <strong>{story.title}</strong>
                  <p>{story.status}{story.source?.name ? ` · ${story.source.name}` : ''}</p>
                  <a href={story.sourceUrl} target="_blank" rel="noreferrer">Source evidence</a>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                    {currentUser?.permissions?.includes('content.create') &&
                      ['DISCOVERED', 'REJECTED'].includes(story.status) && (
                      <button type="button" className="primary-button" onClick={() => changeLiveNewsStoryStatus(story.id, 'NEEDS_REVIEW')}>
                        Submit for Review
                      </button>
                    )}

                    {currentUser?.permissions?.includes('content.review') && story.status === 'NEEDS_REVIEW' && (
                      <button type="button" className="primary-button" onClick={() => changeLiveNewsStoryStatus(story.id, 'VERIFYING')}>
                        Start Review
                      </button>
                    )}

                    {currentUser?.permissions?.includes('content.review') && story.status === 'VERIFYING' && (
                      <button type="button" className="primary-button" onClick={() => changeLiveNewsStoryStatus(story.id, 'VERIFIED')}>
                        Mark Verified
                      </button>
                    )}

                    {currentUser?.permissions?.includes('content.review') &&
                      ['NEEDS_REVIEW', 'VERIFYING'].includes(story.status) && (
                      <button type="button" className="secondary-button" onClick={() => {
                        const reason = window.prompt('Reason for returning this story to the Creator:')
                        if (reason && reason.trim()) {
                          changeLiveNewsStoryStatus(story.id, 'REJECTED', reason.trim())
                        } else if (reason !== null) {
                          setLiveNewsError('A return reason is required.')
                        }
                      }}>
                        Return to Creator
                      </button>
                    )}
                  </div>

                  {(story.verificationAudit || []).length > 0 && (
                    <details style={{ marginTop: 10 }}>
                      <summary>Editorial history ({story.verificationAudit.length})</summary>
                      {story.verificationAudit.map((entry) => (
                        <p key={entry.id}>
                          {entry.fromStatus} · {entry.toStatus}
                          {' · '}{new Date(entry.createdAt).toLocaleString()}
                          {entry.note ? ` · ${entry.note}` : ''}
                        </p>
                      ))}
                    </details>
                  )}
                </article>
              ))
            )}
          </section>
        </>
      )}
    </section>
  )

  const renderPlaceholder = () => (
    <section className="page-placeholder">
      <p className="eyebrow">
        DIRAFLOW MEDIAAI
      </p>

      <h1>{activePage}</h1>

      <p>
        The {activePage.toLowerCase()} workspace
        is being prepared as part of the
        DiraFlow MediaAI platform.
      </p>

      <button
        className="primary-button"
        onClick={() =>
          handleNavigation('Dashboard')
        }
      >
        Back to Dashboard
      </button>
    </section>
  )

  const renderUsageWorkspace = () => (
    <section className="workspace-page">
      <div className="workspace-heading">
        <p className="eyebrow">DIRAFLOW MEDIAAI</p>
        <h1>Usage &amp; Allowance</h1>
        <p>Review recorded usage and your account status. Current totals reflect voice-preview events only; video tracking will appear when video-processing services are connected.</p>
      </div>
      <div className="panel">
        <button
          type="button"
          onClick={() => {
            loadVoiceUsage()
            loadCreditLedger()
          }}
          disabled={voiceUsageLoading || creditLedgerLoading}
        >
          {voiceUsageLoading || creditLedgerLoading
            ? 'Refreshing...'
            : 'Refresh usage and credits'}
        </button>
        {voiceUsageError && <p role="alert">{voiceUsageError}</p>}
      </div>
      <div className="dashboard-grid">
        <div className="panel">
          <h2>Voice-preview activity summary</h2>
          <p>Total requests: <strong>{voiceUsage?.usage?.total ?? 0}</strong></p>
          <p>Successful: {voiceUsage?.usage?.succeeded ?? 0}</p>
          <p>Failed: {voiceUsage?.usage?.failed ?? 0}</p>
          <p>Blocked: {voiceUsage?.usage?.blocked ?? 0}</p>
        </div>
<div className="panel">
          <h2>Credit account</h2>
        <p>Available credits: <strong>{creditLedger?.credits?.balance ?? 'Unavailable'}</strong></p>
          <p>Account status: {creditLedger?.credits?.status || 'Not loaded'}</p>
        <p>Lifetime credited: {creditLedger?.credits?.lifetimeCredited ?? 'Unavailable'}</p>
        <p>Lifetime debited: {creditLedger?.credits?.lifetimeDebited ?? 'Unavailable'}</p>
          {creditLedgerLoading && <p>Loading credit account...</p>}
          {creditLedger?.credits?.status === 'NOT_INITIALIZED' && (
            <p>No credit account has been initialized for this organisation.</p>
          )}
          {creditLedgerError && <p role="alert">{creditLedgerError}</p>}
        </div>
        <div className="panel">
          <h2>Subscription allowance</h2>
          <p><strong>Not connected</strong></p>
          <p>{voiceUsage?.subscriptionAllowance?.message || 'Verified plan limits, remaining allowance and reset dates are not available yet.'}</p>
        </div>
        <div className="panel">
          <h2>Voice-preview provider status</h2>
          <p>{voiceUsage?.recentEvents?.some(event => event.errorCode === 'provider_not_configured') ? 'Service configuration is required before previews can run.' : 'Service status is based on recorded events, not a live availability check.'}</p>
        </div>
        <div className="panel">
          <h2>Top-ups and billing</h2>
          <p><strong>Not yet connected</strong></p>
          <p>Secure payment confirmation and DiraFlow credit allocation are not available yet. No payment has been initiated.</p>
        </div>
      </div>
<div className="panel">
        <h2>Recent credit transactions</h2>
        {creditLedgerError && <p role="alert">{creditLedgerError}</p>}
        {(creditLedger?.transactions || []).map(transaction => (
          <div className="workspace-notice" key={transaction.id}>
            <strong>{String(transaction.type || 'Transaction').replace(/_/g, ' ')}</strong>
                        {' · '}
            {transaction.description && <p>{transaction.description}</p>}
            <p>{transaction.createdAt ? new Date(transaction.createdAt).toLocaleString() : 'Date unavailable'}</p>
          </div>
        ))}
        {!creditLedgerLoading && !creditLedgerError &&
          !(creditLedger?.transactions || []).length && (
            <p>No credit transactions have been recorded.</p>
          )}
      </div>
      <div className="panel">
        <h2>Recent voice-preview history</h2>
        {(voiceUsage?.recentEvents || []).map(event => (
          <div className="workspace-notice" key={event.id}>
            <strong>{String(event.operation || 'Voice preview').replace(/_/g, ' ')}</strong>
                        {' · '}
            <p>{event.createdAt ? new Date(event.createdAt).toLocaleString() : 'Date unavailable'}</p>
            {event.errorCode && <p>Details: {String(event.errorCode).replace(/_/g, ' ')}</p>}
          </div>
        ))}
        {!voiceUsageLoading && !(voiceUsage?.recentEvents || []).length && <p>No recorded events returned.</p>}
      </div>
    </section>
  )
  const renderPodcastWorkspace = () => (
    <section className="workspace-page">
      <div className="workspace-heading">
        <p className="eyebrow">DIRAFLOW MEDIAAI STUDIO</p>
        <h1>Podcast / Public Discussion</h1>
        <p>Plan interviews, panel discussions and licensed-persona productions.</p>
      </div>

      <div className="workspace-notice">
        <strong>Production workspace prototype</strong>
        <span>Session planning is available here. Audio/video generation and publishing require connected production services.</span>
      </div>

      <form className="workspace-panel" onSubmit={(event) => {
        event.preventDefault()
        try {
          const plan = {
            ...podcastForm,
            id: `${Date.now()}`,
            savedAt: new Date().toISOString(),
          }
          const nextPlans = [plan, ...savedPodcastPlans].slice(0, 10)
          localStorage.setItem('diraflow_podcast_plans', JSON.stringify(nextPlans))
          setSavedPodcastPlans(nextPlans)
          setWorkspaceNotice(`Session plan saved for "${plan.title || 'Untitled discussion'}". Production integrations are not connected yet.`)
        } catch {
          setWorkspaceNotice('Could not save the session plan in this browser. Check browser storage settings and try again.')
        }
      }}>
        <div className="workspace-panel-heading">
          <h2>Session brief</h2>
          <p>Define the discussion before production.</p>
        </div>

        <div className="workspace-form-grid">
          <label className="workspace-field">
            <span>Session title</span>
            <input value={podcastForm.title} onChange={(event) => setPodcastForm({ ...podcastForm, title: event.target.value })} placeholder="e.g. The future of African SMEs" />
          </label>

          <label className="workspace-field">
            <span>Discussion format</span>
            <select value={podcastForm.format} onChange={(event) => setPodcastForm({ ...podcastForm, format: event.target.value })}>
              <option>Interview</option>
              <option>Panel discussion</option>
              <option>Podcast conversation</option>
              <option>Public affairs discussion</option>
              <option>Roundtable</option>
            </select>
          </label>

          <label className="workspace-field">
            <span>Licensed persona</span>
            <select value={podcastForm.persona} onChange={(event) => setPodcastForm({ ...podcastForm, persona: event.target.value })}>
              <option>Actor</option>
              <option>Professional Executive</option>
              <option>Clergy</option>
            </select>
          </label>

          <label className="workspace-field">
            <span>Language</span>
            <select value={podcastForm.language} onChange={(event) => setPodcastForm({ ...podcastForm, language: event.target.value })}>
              <option>UK English</option>
              <option>American English</option>
              <option>French</option>
              <option>Spanish</option>
              <option>Portuguese</option>
              <option>Swahili</option>
              <option>Arabic</option>
              <option>Hausa</option>
              <option>Yoruba</option>
              <option>Igbo</option>
            </select>
          </label>

          <label className="workspace-field">
            <span>Production mode</span>
            <select value={podcastForm.production} onChange={(event) => setPodcastForm({ ...podcastForm, production: event.target.value })}>
              <option>Audio and video</option>
              <option>Audio only</option>
              <option>Video only</option>
            </select>
          </label>

          <label className="workspace-field">
            <span>Discussion topic</span>
            <input value={podcastForm.topic} onChange={(event) => setPodcastForm({ ...podcastForm, topic: event.target.value })} placeholder="What will the conversation cover?" />
          </label>

          <label className="workspace-field workspace-field-full">
            <span>Discussion brief and key questions</span>
            <textarea rows={5} value={podcastForm.brief} onChange={(event) => setPodcastForm({ ...podcastForm, brief: event.target.value })} placeholder="Add context, intended audience, talking points and questions." />
          </label>
        </div>

        <div className="workspace-actions">
          <button className="primary-button" type="submit">Save session plan</button>
          <span>Persona use is subject to the relevant licence and permissions.</span>
        </div>
      </form>

      {savedPodcastPlans.length > 0 && (
        <div className="workspace-panel">
          <div className="workspace-panel-heading">
            <h2>Saved session plans</h2>
            <p>Stored in this browser. Up to 10 recent plans are retained.</p>
          </div>
          <div className="workspace-saved-list">
            {savedPodcastPlans.map((plan) => (
              <div className="workspace-saved-item" key={plan.id}>
                <div>
                  <strong>{plan.title || 'Untitled discussion'}</strong>
                        {' · '}
                  <small>{plan.topic || 'No topic added'}</small>
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => {
                    setPodcastForm({
                      title: plan.title || '',
                      format: plan.format || 'Interview',
                      persona: plan.persona || 'Professional Executive',
                      language: plan.language || 'UK English',
                      production: plan.production || 'Audio and video',
                      topic: plan.topic || '',
                      brief: plan.brief || '',
                    })
                    setWorkspaceNotice(`Loaded "${plan.title || 'Untitled discussion'}" into the session form.`)
                  }}
                >
                  Load plan
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {workspaceNotice && <p className="workspace-feedback" role="status">{workspaceNotice}</p>}
    </section>
  )

  const renderReceptionistWorkspace = () => (
    <section className="workspace-page">
      <div className="workspace-heading">
        <p className="eyebrow">BUSINESS COMMUNICATIONS</p>
        <h1>AI Receptionist</h1>
        <p>Configure how a future virtual receptionist should greet, triage and route enquiries.</p>
      </div>

      <div className="workspace-notice">
        <strong>Configuration prototype</strong>
        <span>This form does not answer live calls or send messages. Telephony, messaging and voice services must be connected before activation.</span>
      </div>

      <form className="workspace-panel" onSubmit={(event) => {
        event.preventDefault()
        try {
          localStorage.setItem('diraflow_receptionist_config', JSON.stringify(receptionistForm))
          setWorkspaceNotice(`Receptionist settings saved for "${receptionistForm.businessName || 'your business'}" in this browser. Live call handling is not connected.`)
        } catch {
          setWorkspaceNotice('Could not save receptionist settings in this browser. Check browser storage settings and try again.')
        }
      }}>
        <div className="workspace-panel-heading">
          <h2>Receptionist settings</h2>
          <p>Set the business identity, response guidance and escalation preferences.</p>
        </div>

        <div className="workspace-form-grid">
          <label className="workspace-field">
            <span>Business or production name</span>
            <input value={receptionistForm.businessName} onChange={(event) => setReceptionistForm({ ...receptionistForm, businessName: event.target.value })} placeholder="Business name" />
          </label>

          <label className="workspace-field">
            <span>Route enquiries to</span>
            <select value={receptionistForm.routeTo} onChange={(event) => setReceptionistForm({ ...receptionistForm, routeTo: event.target.value })}>
              <option>Production team</option>
              <option>Business development</option>
              <option>Customer support</option>
              <option>Finance team</option>
              <option>Human operator</option>
            </select>
          </label>

          <label className="workspace-field workspace-field-full">
            <span>Opening greeting</span>
            <textarea rows={3} value={receptionistForm.greeting} onChange={(event) => setReceptionistForm({ ...receptionistForm, greeting: event.target.value })} placeholder="Thank you for contacting us. How may I direct your enquiry?" />
          </label>

          <label className="workspace-field workspace-field-full">
            <span>Receptionist instructions</span>
            <textarea rows={5} value={receptionistForm.instructions} onChange={(event) => setReceptionistForm({ ...receptionistForm, instructions: event.target.value })} placeholder="Describe business hours, FAQs, information to collect and when to transfer to a person." />
          </label>
        </div>

        <div className="workspace-preferences">
          <label className="workspace-check">
            <input type="checkbox" checked={receptionistForm.captureContact} onChange={(event) => setReceptionistForm({ ...receptionistForm, captureContact: event.target.checked })} />
            <span>
              <strong>Capture contact details</strong>
              <small>Request caller name and preferred contact method when appropriate.</small>
            </span>
          </label>

          <label className="workspace-check">
            <input type="checkbox" checked={receptionistForm.escalateUrgent} onChange={(event) => setReceptionistForm({ ...receptionistForm, escalateUrgent: event.target.checked })} />
            <span>
              <strong>Escalate urgent enquiries</strong>
              <small>Direct urgent or sensitive matters to a human contact.</small>
            </span>
          </label>
        </div>

        <div className="workspace-actions">
          <button className="primary-button" type="submit">Save receptionist settings</button>
          <button
            className="secondary-button"
            type="button"
            onClick={() => {
              const business = receptionistForm.businessName.trim() || 'your business'
              const rawGreeting = receptionistForm.greeting.trim()
              const escapedBusiness = business.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
              const greetingWithoutBusiness = rawGreeting
                .replace(new RegExp(`^(?:thank you for\\s+)?(?:calling|contacting)\\s+${escapedBusiness}[,.!\\s]*`, 'i'), '')
                .trim()
              const opening = `Thank you for calling ${business}.`
              const greeting = greetingWithoutBusiness || 'Good morning. How may I help you today?'
              const contactLine = receptionistForm.captureContact
                ? 'Contact handling: The receptionist may request the caller\u2019s name and preferred contact method when appropriate.'
                : 'Contact handling: Do not request contact details in this sample.'
              const escalationLine = receptionistForm.escalateUrgent
                ? `Escalation: Urgent or sensitive enquiries should be referred to a human contact. Intended routing team: ${receptionistForm.routeTo}.`
                : `Routing: Intended team is ${receptionistForm.routeTo}. Urgent escalation is disabled in this configuration.`
              setReceptionistPreview([opening, greeting, contactLine, escalationLine].join('\n\n'))
              const internalGuidance = receptionistForm.instructions.trim()
                || 'Announce the configured business name first, then deliver the configured opening greeting exactly once. Listen to the caller and identify the enquiry before responding.'
              setReceptionistGuidancePreview(
                internalGuidance.replace(
                  /Begin with the configured greeting:\s*["\u201C\u201D]*/gi,
                  'Announce the configured business name first, then deliver the configured opening greeting exactly once. '
                )
              )
            }}
          >
            Preview sample response
          </button>
        </div>

        <span>Settings are stored in this browser. Live call handling is not connected.</span>
      </form>

        <div className="workspace-panel receptionist-chat-panel">
        <div className="workspace-panel-heading">
          <h2>Test the receptionist</h2>
          <p>Try a sample conversation using your current settings.</p>
        </div>

        <div
          role="log"
          aria-live="polite"
          aria-label="Receptionist conversation"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            maxHeight: '360px',
            overflowY: 'auto',
            padding: '12px',
            marginBottom: '16px',
            border: '1px solid var(--border-color, #d8dee8)',
            borderRadius: '10px',
          }}
        >
          {receptionistMessages.length === 0 && (
            <p className="workspace-feedback">
              Start with "Hello", "What services do you offer?", or "I need urgent help".
            </p>
          )}

          {receptionistMessages.map((item, index) => (
            <div
              key={`${item.role}-${index}`}
              style={{
                alignSelf: item.role === 'caller' ? 'flex-end' : 'flex-start',
                maxWidth: '90%',
                padding: '10px 12px',
                borderRadius: '10px',
                background: item.role === 'caller' ? '#e8f1ff' : '#f1f3f5',
                color: '#202733',
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
              }}
            >
              <strong>
                {item.role === 'caller' ? 'You' : 'Receptionist simulator'}
              </strong>
              <p style={{ margin: '6px 0 0' }}>{item.text}</p>
              {item.role !== 'caller' && (
                <button
                  type="button"
                  onClick={() => {
                    if (selectedVoice) {
                      previewVoice(selectedVoice, item.text.slice(0, 1200));
                    }
                  }}
                  disabled={!selectedVoice}
                  aria-label="Play receptionist reply using the selected voice"
                  style={{
                    marginTop: '10px',
                    padding: '6px 10px',
                    border: '1px solid #c8d0dc',
                    borderRadius: '6px',
                    background: '#ffffff',
                    color: '#202733',
                    cursor: selectedVoice ? 'pointer' : 'not-allowed',
                  }}
                >
                  {isVoicePreviewing && previewingVoiceId === selectedVoice?.id
                    ? 'Stop voice preview'
                    : 'Play reply with selected voice'}
                </button>
              )}
              {item.escalation && (
                <p style={{ margin: '8px 0 0', fontWeight: 600 }}>
                  Escalation flag: human follow-up indicated.
                </p>
              )}
              {item.notice && (
                <small style={{ display: 'block', marginTop: '8px' }}>
                  {item.notice}
                </small>
              )}
            </div>
          ))}
        </div>

        <label className="workspace-field">
          <span>Your test message</span>
          <textarea
            rows={3}
            maxLength={1000}
            value={receptionistInput}
            onChange={(event) => setReceptionistInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                handleReceptionistSend()
              }
            }}
            placeholder="Type a caller's message. Press Enter to send; Shift+Enter for a new line."
            disabled={receptionistSending}
          />
        </label>

        {receptionistChatError && (
          <p className="workspace-feedback" role="alert">
            {receptionistChatError}
          </p>
        )}

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '12px' }}>
          <button
            type="button"
            className="primary-button"
            onClick={handleReceptionistSend}
            disabled={receptionistSending || !receptionistInput.trim()}
          >
          {receptionistSending ? 'Responding...' : 'Send test message'}
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              setReceptionistMessages([])
              setReceptionistChatError('')
              setReceptionistInput('')
            }}
            disabled={receptionistSending}
          >
            Clear conversation
          </button>
        </div>

        <p className="workspace-feedback" style={{ marginTop: '12px' }}>
          Prototype only. The simulator does not place or receive calls, transfer callers,
          notify staff, or send messages. Contact details entered here are not saved by this chat panel.
        </p>
      </div>


      {receptionistPreview && (
        <div className="workspace-panel" aria-live="polite">
          <div className="workspace-panel-heading">
            <h2>Sample receptionist response</h2>
                        {' · '}
          </div>
          <p className="workspace-feedback" style={{ whiteSpace: 'pre-wrap' }}>{receptionistPreview}</p>
          <button
            className="secondary-button"
            type="button"
            disabled={!selectedVoice}
            onClick={() => {
              const spokenGreeting = receptionistPreview.split('\n\n').slice(0, 2).join(' ')
              previewVoice(selectedVoice, spokenGreeting)
            }}
          >
            {isVoicePreviewing && previewingVoiceId === selectedVoice?.id
              ? 'Stop greeting preview'
              : 'Play greeting with selected voice'}
          </button>
          <div className="workspace-panel-heading">
            <h2>Internal guidance (not spoken to callers)</h2>
          </div>
          <p className="workspace-feedback" style={{ whiteSpace: 'pre-wrap' }}>{receptionistGuidancePreview}</p>
        </div>
      )}

      {workspaceNotice && <p className="workspace-feedback" role="status">{workspaceNotice}</p>}
    </section>
  )
  const createSigningDraft = async (event) => {
    event.preventDefault()
    setSigningDraftError('')

    if (!userPermissions.includes('signing.envelopes.create')) {
      setSigningDraftError('You do not have permission to create signing envelopes.')
      return
    }

    const file = signingDraftFile
    if (!file || (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf'))) {
      setSigningDraftError('Choose a PDF document.')
      return
    }

    if (file.size <= 0 || file.size > 25 * 1024 * 1024) {
      setSigningDraftError('The PDF must be non-empty and no larger than 25 MB.')
      return
    }

    const participantLines = signingParticipantsText
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)

    if (participantLines.length < 1 || participantLines.length > 20) {
      setSigningDraftError('Enter between 1 and 20 signatories.')
      return
    }

    const participants = []
    const seenEmails = new Set()

    for (let index = 0; index < participantLines.length; index += 1) {
      const parts = participantLines[index].split('|').map(part => part.trim())
      const name = parts[0] || ''
      const email = (parts[1] || '').toLowerCase()

      if (parts.length !== 2 || !name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setSigningDraftError(`Signatory line ${index + 1} must use: Name | email`)
        return
      }

      if (seenEmails.has(email)) {
        setSigningDraftError(`The email address ${email} appears more than once.`)
        return
      }

      seenEmails.add(email)
      participants.push({ name, email })
    }

    if (!signingDraftTitle.trim()) {
      setSigningDraftError('Enter a document title.')
      return
    }

    setSigningDraftSubmitting(true)

    try {
      const formData = new FormData()
      formData.append('file', file)
      formData.append('title', signingDraftTitle.trim())
      formData.append('description', signingDraftDescription.trim())
      formData.append('participants', JSON.stringify(participants))

      const payload = await apiRequest('/api/signing/envelopes', {
        method: 'POST',
        body: formData,
      })

      if (!payload?.success || !payload?.envelope) {
        throw new Error('The signing service did not confirm the draft.')
      }

      setSigningDraftEnvelope(payload.envelope)
      setSigningDraftTitle('')
      setSigningDraftDescription('')
      setSigningDraftFile(null)
      setSigningParticipantsText('')
    } catch (error) {
      setSigningDraftError(error.message || 'Unable to create the signing draft.')
    } finally {
      setSigningDraftSubmitting(false)
    }
  }

  const loadSigningEnvelopes = async () => {

    setSigningEnvelopesLoading(true)
    setSigningEnvelopesError('')

    try {
      const result = await apiRequest('/api/signing/envelopes')
      if (!result?.success) {
        throw new Error(result?.message || 'Signing records could not be loaded.')
      }
      setSigningEnvelopes(Array.isArray(result.envelopes) ? result.envelopes : [])
    } catch (error) {
      setSigningEnvelopesError(error.status === 403 ? 'You do not currently have signing-history access for this organisation. Ask the registered owner or an Organisation Admin to grant it.' : (error.message || 'Signing records could not be loaded.'))
    } finally {
      setSigningEnvelopesLoading(false)
    }
  }

  const loadSigningAccessMembers = async () => {
    setSigningAccessLoading(true)
    setSigningAccessError('')

    try {
      const result = await apiRequest('/api/signing/organization-access')
      if (!result?.success) {
        throw new Error(result?.message || 'Signing access members could not be loaded.')
      }
      setSigningAccessMembers(Array.isArray(result.members) ? result.members : [])
      setSigningAccessManageAvailable(true)
    } catch (error) {
      if (error.status === 403) {
        setSigningAccessManageAvailable(false)
        setSigningAccessMembers([])
        setSigningAccessError('')
      } else {
        setSigningAccessError(error.message || 'Signing access members could not be loaded.')
      }
    } finally {
      setSigningAccessLoading(false)
    }
  }

  const changeSigningAccess = async (member) => {
    if (!member?.id || signingAccessBusyUserId) return

    const userId = member.id
    const wasGranted = Boolean(member.hasAccess)
    setSigningAccessBusyUserId(userId)
    setSigningAccessError('')
    setSigningAccessNotice('')

    try {
      const result = await apiRequest(
        wasGranted
          ? `/api/signing/organization-access/${encodeURIComponent(userId)}`
          : `/api/signing/organization-access/${encodeURIComponent(userId)}/grant`,
        { method: wasGranted ? 'DELETE' : 'POST', ...(!wasGranted ? { body: JSON.stringify({}) } : {}) }
      )

      if (!result?.success) {
        throw new Error(result?.message || 'Signing access could not be updated.')
      }

      setSigningAccessNotice(
        wasGranted
          ? 'Signing-history access revoked.'
          : 'Signing-history access granted.'
      )
      await loadSigningAccessMembers()
      await loadSigningEnvelopes()
    } catch (error) {
      setSigningAccessError(error.message || 'Signing access could not be updated.')
      await loadSigningAccessMembers()
    } finally {
      setSigningAccessBusyUserId('')
    }
  }
  const distributeSigningEnvelope = async (envelope) => {
    if (!userPermissions.includes('signing.documents.distribute')) {
      setSigningDistributionNotice('You do not have permission to distribute completed agreements.')
      return
    }

    const allSigned = Array.isArray(envelope.participants) &&
      envelope.participants.length > 0 &&
      envelope.participants.every(participant =>
        participant.status === 'CLOSED' && Boolean(participant.signedAt) && Boolean(participant.email)
      )

    if (
      envelope.status !== 'SIGNED' ||
      !envelope.finalDocumentAvailable ||
      !allSigned ||
      (Array.isArray(envelope.deliveries) && envelope.deliveries.length > 0)
    ) {
      setSigningDistributionNotice('This agreement is not eligible for a new distribution attempt.')
      return
    }

    setSigningDistributionBusyId(envelope.id)
    setSigningDistributionNotice('')

    try {
      const result = await apiRequest(
        `/api/signing/envelopes/${encodeURIComponent(envelope.id)}/distribution`,
        { method: 'POST' }
      )

      const sent = Number(result?.sentCount || 0)
      const failed = Number(result?.failedCount || 0)
      const pending = Number(result?.pendingCount || 0)

      setSigningDistributionNotice(
        `Distribution processed: ${sent} sent, ${failed} failed, ${pending} pending. Sent means accepted by the organisation mail server, not confirmed inbox delivery.`
      )
      await loadSigningEnvelopes()
    } catch (error) {
      setSigningDistributionNotice(error.message || 'Distribution could not be processed.')
      await loadSigningEnvelopes()
    } finally {
      setSigningDistributionBusyId('')
    }
  }

  const startSigningFiling = async (envelope) => {
    if (!userPermissions.includes('signing.documents.distribute')) {
      setSigningFilingNotice('You do not have permission to start e-filing.')
      return
    }

    const deliveries = Array.isArray(envelope?.deliveries) ? envelope.deliveries : []
    const distributionComplete =
      deliveries.length > 0 &&
      deliveries.every(delivery => ['SENT', 'DELIVERED'].includes(delivery.status))

    if (
      !['SIGNED', 'DISTRIBUTED'].includes(envelope?.status) ||
      !envelope?.finalDocumentAvailable ||
      !distributionComplete ||
      envelope?.filingRecord
    ) {
      setSigningFilingNotice('This agreement is not ready to start e-filing. Check final distribution and filing status.')
      return
    }

    setSigningFilingBusyId(envelope.id)
    setSigningFilingNotice('')

    try {
      await apiRequest(
        `/api/signing/envelopes/${encodeURIComponent(envelope.id)}/filing/start`,
        { method: 'POST' }
      )
      setSigningFilingNotice('E-filing started. Record the authority, filing reference and evidence below when filing is complete.')
      await loadSigningEnvelopes()
    } catch (error) {
      setSigningFilingNotice(error.message || 'Could not start e-filing.')
      await loadSigningEnvelopes()
    } finally {
      setSigningFilingBusyId('')
    }
  }

  const downloadSigningFilingEvidence = async (envelope) => {
    if (
      !envelope?.id ||
      envelope.filingRecord?.status !== 'FILED' ||
      !envelope.filingRecord?.evidenceAvailable
    ) {
      return
    }

    setSigningEvidenceDownloadBusyId(envelope.id)
    setSigningFilingNotice('')

    try {
      const token = getStoredToken()
      const organizationId = localStorage.getItem('organizationId') || ''
      const workspaceId = localStorage.getItem('workspaceId') || ''

      const response = await fetch(
        `${API_BASE_URL}/api/signing/envelopes/${encodeURIComponent(envelope.id)}/filing/evidence`,
        {
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(organizationId ? { 'x-organization-id': organizationId } : {}),
            ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}),
          },
        }
      )

      if (!response.ok) {
        let errorPayload = null
        try {
          errorPayload = await response.json()
        } catch {
          errorPayload = null
        }

        throw new Error(
          errorPayload?.message ||
          `Filing evidence retrieval failed (${response.status}).`
        )
      }

      const blob = await response.blob()
      if (!blob.size) {
        throw new Error('The filing evidence file is empty.')
      }

      const objectUrl = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      const safeEnvelopeId = String(envelope.id).replace(/[^a-zA-Z0-9_-]/g, '_')

      anchor.href = objectUrl
      anchor.download = `filing-evidence-${safeEnvelopeId}.pdf`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()

      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
      setSigningFilingNotice('Filing evidence download started.')
    } catch (error) {
      setSigningFilingNotice(
        error.message || 'Filing evidence could not be downloaded.'
      )
    } finally {
      setSigningEvidenceDownloadBusyId('')
    }
  }
  const completeSigningFiling = async (event, envelope) => {
    event.preventDefault()

    if (!userPermissions.includes('signing.documents.distribute')) {
      setSigningFilingNotice('You do not have permission to complete e-filing.')
      return
    }

    const filingForm = signingFilingForms[envelope.id] || {}
    const evidence = filingForm.evidence
    if (!filingForm.destination?.trim() || !filingForm.reference?.trim()) {
      setSigningFilingNotice('Enter the filing destination and filing reference.')
      return
    }
    if (!evidence || evidence.type !== 'application/pdf' || evidence.size > 25 * 1024 * 1024) {
      setSigningFilingNotice('Select a valid PDF filing-evidence document no larger than 25 MB.')
      return
    }

    setSigningFilingBusyId(envelope.id)
    setSigningFilingNotice('')

    try {
      const formData = new FormData()
      formData.append('filingDestination', filingForm.destination.trim())
      formData.append('filingReference', filingForm.reference.trim())
      formData.append('notes', (filingForm.notes || '').trim())
      formData.append('evidence', evidence)

      await apiRequest(
        `/api/signing/envelopes/${encodeURIComponent(envelope.id)}/filing/complete`,
        { method: 'POST', body: formData }
      )

      setSigningFilingNotice('Filing evidence recorded. The filing record and governance workflow have been updated.')
      setSigningFilingForms(current => {
        const next = { ...current }
        delete next[envelope.id]
        return next
      })
      await loadSigningEnvelopes()
    } catch (error) {
      setSigningFilingNotice(error.message || 'Could not complete the filing record.')
      await loadSigningEnvelopes()
    } finally {
      setSigningFilingBusyId('')
    }
  }

  const retrySigningDelivery = async (envelope, delivery) => {
    if (!userPermissions.includes('signing.documents.distribute')) {
      setSigningDistributionNotice('You do not have permission to retry final agreement deliveries.')
      return
    }

    if (
      envelope?.status !== 'SIGNED' ||
      !envelope?.finalDocumentAvailable ||
      !delivery?.id ||
      delivery?.purpose !== 'FINAL_DISTRIBUTION' ||
      delivery?.status !== 'FAILED' ||
      !delivery?.recipientParticipantId
    ) {
      setSigningDistributionNotice('Only a failed final delivery for a signed agreement can be retried.')
      return
    }

    const busyId = `retry:${delivery.id}`
    setSigningDistributionBusyId(busyId)
    setSigningDistributionNotice('')

    try {
      await apiRequest(
        `/api/signing/envelopes/${encodeURIComponent(envelope.id)}/deliveries/${encodeURIComponent(delivery.id)}/retry`,
        { method: 'POST' }
      )

      setSigningDistributionNotice(
        'Retry request processed. Refresh the delivery status to confirm the mail server outcome.'
      )
      await loadSigningEnvelopes()
    } catch (error) {
      setSigningDistributionNotice(error.message || 'The failed delivery could not be retried.')
      await loadSigningEnvelopes()
    } finally {
      setSigningDistributionBusyId('')
    }
  }

  useEffect(() => {
    if (!['Documents & Signing', 'E-filing'].includes(activePage)) return

    if (!currentUser) {
      setSigningEnvelopes([])
      setSigningEnvelopesError('')
      return
    }

    let cancelled = false
    setSigningEnvelopesLoading(true)
    setSigningEnvelopesError('')

    apiRequest('/api/signing/envelopes')
      .then(result => {
        if (cancelled) return
        if (!result?.success) {
          throw new Error(result?.message || 'Signing records could not be loaded.')
        }
        setSigningEnvelopes(Array.isArray(result.envelopes) ? result.envelopes : [])
      })
      .catch(error => {
        if (!cancelled) {
          setSigningEnvelopesError(error.status === 403 ? 'You do not currently have signing-history access for this organisation. Ask the registered owner or an Organisation Admin to grant it.' : (error.message || 'Signing records could not be loaded.'))
        }
      })
      .finally(() => {
        if (!cancelled) setSigningEnvelopesLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [activePage, currentUser, selectedOrganizationId, selectedWorkspaceId])
  useEffect(() => {
    if (activePage !== 'Documents & Signing' || !currentUser) {
      setSigningAccessMembers([])
      setSigningAccessManageAvailable(false)
      setSigningAccessError('')
      return
    }

    loadSigningAccessMembers()
  }, [activePage, currentUser, selectedOrganizationId])
  const renderSigningWorkspace = ({ filingOnly = false } = {}) => {
    return (
      <section className="workspace-page">
        <div className="workspace-heading">
          <p className="eyebrow">{filingOnly ? 'DOCUMENT GOVERNANCE' : 'DOCUMENT MANAGEMENT'}</p>
          <h1>{filingOnly ? 'E-filing' : 'Documents & Signing'}</h1>
          <p>{filingOnly ? 'Track agreements awaiting filing, record completed filings and retrieve filing evidence.' : 'Prepare PDF documents and create controlled signing drafts for your organisation.'}</p>
        </div>

        {!filingOnly && <div className="workspace-notice">
          <strong>Draft creation only</strong>
          <span>Creating a draft does not send invitations, request identity verification, collect signatures or file the document. Those remain separate workflow stages.</span>
        </div>}

        {!filingOnly && signingDraftEnvelope && (
          <div className="workspace-panel" role="status" style={{ marginBottom: 22 }}>
            <div className="workspace-panel-heading">
              <h2>Signing draft created</h2>
              <p>The document and signatory order have been saved. No invitations have been sent.</p>
            </div>
            <p><strong>Reference:</strong> {signingDraftEnvelope.reference || 'Created'}</p>
            <p><strong>Status:</strong> {signingDraftEnvelope.status || 'DRAFT'}</p>
            <p><strong>Document:</strong> {signingDraftEnvelope.document?.filename || signingDraftEnvelope.documentFilename || signingDraftFile?.name || 'PDF document'}</p>
            {Array.isArray(signingDraftEnvelope.participants) && (
              <>
                <h3>Signatories</h3>
                <ol>
                  {signingDraftEnvelope.participants.map((participant, index) => (
                    <li key={participant.id || `${participant.email}-${index}`}>
                      {participant.name} · {participant.email}
                    </li>
                  ))}
                </ol>
              </>
            )}
          </div>
        )}

                        {!filingOnly && signingAccessManageAvailable && (
              <div className="workspace-panel" style={{ marginTop: 22 }}>
                <div className="workspace-panel-heading">
                  <div>
                    <h2>Signing-history access</h2>
                    <p>The registered owner and authorised Organisation Admins can manage access for active organisation members.</p>
                  </div>
                  <button
                    type="button"
                    onClick={loadSigningAccessMembers}
                    disabled={signingAccessLoading}
                  >
                    {signingAccessLoading ? 'Refreshing...' : 'Refresh members'}
                  </button>
                </div>

                {signingAccessLoading && <p role="status">Loading organisation members...</p>}
                {signingAccessError && <p role="alert">{signingAccessError}</p>}
                {signingAccessNotice && <p role="status">{signingAccessNotice}</p>}

                {!signingAccessLoading && signingAccessMembers.length === 0 && (
                  <p>No active organisation members were returned.</p>
                )}

                {signingAccessMembers.map(member => {
                  const memberName = [member.firstName, member.lastName]
                    .filter(Boolean)
                    .join(' ') || member.email || 'Organisation member'

                  return (
                    <div
                      key={member.id}
                      className="workspace-actions"
                      style={{
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '10px 0',
                        borderBottom: '1px solid var(--border-color, #444)'
                      }}
                    >
                      <div>
                        <strong>{memberName}</strong>
                        {member.email && <div><small>{member.email}</small></div>}
                        <small>
                          {member.isOwner
                            ? 'Registered owner — automatic access'
                            : member.hasAccess
                              ? 'Signing-history access granted'
                              : 'No signing-history access'}
                        </small>
                      </div>

                      {!member.isOwner && (
                        <button
                          type="button"
                          onClick={() => changeSigningAccess(member)}
                          disabled={Boolean(signingAccessBusyUserId)}
                        >
                          {signingAccessBusyUserId === member.id
                            ? 'Updating...'
                            : member.hasAccess
                              ? 'Revoke access'
                              : 'Grant access'}
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            {currentUser && (
      <div className="workspace-panel" style={{ marginTop: 22 }}>
        <div className="workspace-panel-heading">
          <div>
            <h2>Signing workflow history</h2>
            <p>Track signatures, final agreement distribution and filing separately.</p>
          </div>
          <button
            type="button"
            className="secondary-button"
            onClick={loadSigningEnvelopes}
            disabled={signingEnvelopesLoading}
          >
            {signingEnvelopesLoading ? 'Refreshing...' : 'Refresh records'}
          </button>
        </div>

        {signingEnvelopesError && <p role="alert">{signingEnvelopesError}</p>}
        {signingDistributionNotice && <p role="status">{signingDistributionNotice}</p>}
        {signingFilingNotice && <p role="status">{signingFilingNotice}</p>}
        {signingEnvelopesLoading && signingEnvelopes.length === 0 && (
          <p>Loading signing records...</p>
        )}
        {!signingEnvelopesLoading && signingEnvelopes.length === 0 && !signingEnvelopesError && (
          <p>No signing envelopes are available for this organisation.</p>
        )}

        {signingEnvelopes.filter(envelope => {
          if (!filingOnly) return true
          if (envelope.filingRecord) return true
          const deliveries = Array.isArray(envelope.deliveries) ? envelope.deliveries : []
          return userPermissions.includes('signing.documents.distribute') &&
            ['SIGNED', 'DISTRIBUTED'].includes(envelope.status) &&
            envelope.finalDocumentAvailable &&
            deliveries.length > 0 &&
            deliveries.every(delivery => ['SENT', 'DELIVERED'].includes(delivery.status))
        }).map(envelope => {
          const participants = Array.isArray(envelope.participants) ? envelope.participants : []
          const deliveries = Array.isArray(envelope.deliveries) ? envelope.deliveries : []
          const allSigned = participants.length > 0 && participants.every(participant =>
            participant.status === 'CLOSED' && Boolean(participant.signedAt) && Boolean(participant.email)
          )
          const canDistribute =
            userPermissions.includes('signing.documents.distribute') &&
            envelope.status === 'SIGNED' &&
            envelope.finalDocumentAvailable &&
            allSigned &&
            deliveries.length === 0

          return (
            <div key={envelope.id} className="workspace-notice" style={{ marginTop: 14 }}>
              <strong>{envelope.title || envelope.reference || 'Signing envelope'}</strong>
              <span>
                Reference: {envelope.reference || envelope.externalReference || envelope.id}
                {' | '}Envelope status: {envelope.status}
              </span>
              <span>
                Final agreement: {envelope.finalDocumentAvailable ? 'Prepared' : 'Not yet available'}
              </span>

              <div>
                <strong>Signatories</strong>
                {participants.length === 0 && <p>No signatories recorded.</p>}
                {participants.map(participant => (
                  <p key={participant.id}>
                    {participant.signingOrder}. {participant.name} ({participant.email})
                    {' - '}{participant.status}
                    {participant.identityVerifiedAt ? ' - Identity verified' : ' - Identity not verified'}
                    {participant.signedAt
                      ? ` - Signed ${new Date(participant.signedAt).toLocaleString()}`
                      : ' - Awaiting signature'}
                  </p>
                ))}
              </div>

              <div>
                <strong>Final distribution</strong>
                {deliveries.length === 0 && <p>Not distributed.</p>}
                {deliveries.map(delivery => {
                  const retryBusyId = `retry:${delivery.id}`
                  const canRetryDelivery =
                    userPermissions.includes('signing.documents.distribute') &&
                    envelope.status === 'SIGNED' &&
                    envelope.finalDocumentAvailable &&
                    delivery.purpose === 'FINAL_DISTRIBUTION' &&
                    delivery.status === 'FAILED' &&
                    Boolean(delivery.recipientParticipantId)

                  return (
                    <div key={delivery.id}>
                      <p>
                        {delivery.recipientName || delivery.recipientEmail}
                        {' - '}{delivery.status}
                        {delivery.sentAt
                          ? ` - Mail server accepted ${new Date(delivery.sentAt).toLocaleString()}`
                          : ''}
                        {delivery.deliveredAt
                          ? ` - Delivery event recorded ${new Date(delivery.deliveredAt).toLocaleString()}`
                          : ''}
                        {delivery.failedAt
                          ? ` - Failed ${new Date(delivery.failedAt).toLocaleString()}`
                          : ''}
                        {delivery.bouncedAt
                          ? ` - Bounced ${new Date(delivery.bouncedAt).toLocaleString()}`
                          : ''}
                      </p>
                      {canRetryDelivery && (
                        <div className="workspace-actions">
                          <button
                            type="button"
                            onClick={() => retrySigningDelivery(envelope, delivery)}
                            disabled={signingDistributionBusyId === retryBusyId}
                          >
                            {signingDistributionBusyId === retryBusyId
                              ? 'Retrying delivery...'
                              : 'Retry failed delivery'}
                          </button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>

              <div>
                <strong>E-filing</strong>
                {envelope.filingRecord ? (
                  <p>
                    {envelope.filingRecord.status}
                    {envelope.filingRecord.filingDestination
                      ? ` - Destination: ${envelope.filingRecord.filingDestination}`
                      : ''}
                    {envelope.filingRecord.filingReference
                      ? ` - Reference: ${envelope.filingRecord.filingReference}`
                      : ''}
                    {envelope.filingRecord.filedAt
                      ? ` - Filed ${new Date(envelope.filingRecord.filedAt).toLocaleString()}`
                      : ''}
                  </p>
                ) : (
                  <p>Not filed.</p>
                )}
                {envelope.filingRecord?.status === 'FILED' &&
                  envelope.filingRecord?.evidenceAvailable && (
                    <div className="workspace-actions">
                      <button
                        type="button"
                        onClick={() => downloadSigningFilingEvidence(envelope)}
                        disabled={signingEvidenceDownloadBusyId === envelope.id}
                      >
                        {signingEvidenceDownloadBusyId === envelope.id
                          ? 'Downloading evidence...'
                          : 'Download filing evidence'}
                      </button>
                    </div>
                  )}              </div>

              {userPermissions.includes('signing.documents.distribute') &&
                !envelope.filingRecord &&
                ['SIGNED', 'DISTRIBUTED'].includes(envelope.status) &&
                envelope.finalDocumentAvailable &&
                deliveries.length > 0 &&
                deliveries.every(delivery => ['SENT', 'DELIVERED'].includes(delivery.status)) && (
                  <div className="workspace-actions">
                    <button
                      type="button"
                      onClick={() => startSigningFiling(envelope)}
                      disabled={signingFilingBusyId === envelope.id}
                    >
                      {signingFilingBusyId === envelope.id ? 'Starting e-filing...' : 'Start e-filing'}
                    </button>
                  </div>
                )}

              {envelope.filingRecord?.status === 'IN_PROGRESS' &&
                userPermissions.includes('signing.documents.distribute') && (
                  <form
                    className="workspace-panel"
                    style={{ marginTop: 12 }}
                    onSubmit={event => completeSigningFiling(event, envelope)}
                  >
                    <div className="workspace-panel-heading">
                      <h3>Record completed filing</h3>
                      <p>After filing with the relevant authority, record its reference and upload the filing evidence.</p>
                    </div>
                    <div className="workspace-form-grid">
                      <label className="workspace-field">
                        <span>Filing destination / authority</span>
                        <input
                          type="text"
                          value={signingFilingForms[envelope.id]?.destination || ''}
                          onChange={event => setSigningFilingForms(current => ({ ...current, [envelope.id]: { ...(current[envelope.id] || {}), destination: event.target.value } }))}
                          placeholder="e.g. CAC, FIRS, State IRS, CBN"
                          maxLength={200}
                          required
                          disabled={signingFilingBusyId === envelope.id}
                        />
                      </label>
                      <label className="workspace-field">
                        <span>Filing reference</span>
                        <input
                          type="text"
                          value={signingFilingForms[envelope.id]?.reference || ''}
                          onChange={event => setSigningFilingForms(current => ({ ...current, [envelope.id]: { ...(current[envelope.id] || {}), reference: event.target.value } }))}
                          placeholder="Reference issued by the authority"
                          maxLength={200}
                          required
                          disabled={signingFilingBusyId === envelope.id}
                        />
                      </label>
                      <label className="workspace-field workspace-field-full">
                        <span>Notes (optional)</span>
                        <textarea
                          rows={3}
                          value={signingFilingForms[envelope.id]?.notes || ''}
                          onChange={event => setSigningFilingForms(current => ({ ...current, [envelope.id]: { ...(current[envelope.id] || {}), notes: event.target.value } }))}
                          maxLength={2000}
                          disabled={signingFilingBusyId === envelope.id}
                        />
                      </label>
                      <label className="workspace-field workspace-field-full">
                        <span>Filing evidence PDF (maximum 25 MB)</span>
                        <input
                          type="file"
                          accept=".pdf,application/pdf"
                          required
                          disabled={signingFilingBusyId === envelope.id}
                          onChange={event => setSigningFilingForms(current => ({ ...current, [envelope.id]: { ...(current[envelope.id] || {}), evidence: event.target.files?.[0] || null } }))}
                        />
                        {signingFilingForms[envelope.id]?.evidence && (
                          <small>{signingFilingForms[envelope.id].evidence.name} ({Math.ceil(signingFilingForms[envelope.id].evidence.size / 1024)} KB)</small>
                        )}
                      </label>
                    </div>
                    <div className="workspace-actions">
                      <button type="submit" disabled={signingFilingBusyId === envelope.id}>
                        {signingFilingBusyId === envelope.id ? 'Recording filing...' : 'Record filing and close case'}
                      </button>
                    </div>
                  </form>
                )}

              {canDistribute && (
                <div className="workspace-actions">
                  <button
                    type="button"
                    onClick={() => distributeSigningEnvelope(envelope)}
                    disabled={signingDistributionBusyId === envelope.id}
                  >
                    {signingDistributionBusyId === envelope.id
                      ? 'Processing distribution...'
                      : 'Distribute completed agreement'}
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </div>
    )}
    {!filingOnly && userPermissions.includes('signing.envelopes.create') && (<div className="workspace-panel">
          <div className="workspace-panel-heading">
            <h2>Create signing draft</h2>
            <p>Upload one PDF and enter signatories in the order they should sign.</p>
          </div>

          <form onSubmit={createSigningDraft}>
            <div className="workspace-form-grid">
              <label className="workspace-field workspace-field-full">
                <span>Document title</span>
                <input
                  type="text"
                  value={signingDraftTitle}
                  onChange={event => setSigningDraftTitle(event.target.value)}
                  maxLength={160}
                  required
                  placeholder="e.g. Service Agreement"
                />
              </label>

              <label className="workspace-field workspace-field-full">
                <span>Description (optional)</span>
                <textarea
                  value={signingDraftDescription}
                  onChange={event => setSigningDraftDescription(event.target.value)}
                  maxLength={2000}
                  placeholder="Add a short internal description"
                />
              </label>

              <label className="workspace-field workspace-field-full">
                <span>PDF document (maximum 25 MB)</span>
                <input
                  type="file"
                  accept=".pdf,application/pdf"
                  required
                  onChange={handleSigningDraftFileChange}
                />
                {signingDraftPreviewStatus && (
                  <small role="status">{signingDraftPreviewStatus}</small>
                )}
                {signingDraftFile && (
                  <small>{signingDraftFile.name} · {(signingDraftFile.size / (1024 * 1024)).toFixed(2)} MB</small>
                )}
              </label>

              <label className="workspace-field workspace-field-full">
                <span>Signatories — one per line, in signing order</span>
                <textarea
                  value={signingParticipantsText}
                  onChange={event => setSigningParticipantsText(event.target.value)}
                  required
                  placeholder={'Jane Doe | jane@example.com\nJohn Smith | john@example.com'}
                />
                <small>Enter between 1 and 20 signatories. Each email address must be unique.</small>
              </label>
            </div>

            {signingDraftError && (
              <p className="workspace-feedback" role="alert">{signingDraftError}</p>
            )}

            <div className="workspace-actions">
              <button
                className="primary-button"
                type="submit"
                disabled={signingDraftSubmitting}
              >
                {signingDraftSubmitting ? 'Creating draft...' : 'Create signing draft'}
              </button>
            </div>
          </form>
        </div>
    )}


        <div className="workspace-panel" style={{ marginTop: 22 }}>
          <div className="workspace-panel-heading">
            <h2>Actor contracts</h2>
            <p>Actor contract signing uses separate Actor-specific authority and delegation controls. It is not initiated through this general document-draft form.</p>
          </div>
        </div>
      </section>
    )
  }

  async function handleCreateOrganizationInvitation(event) {
  event.preventDefault()
  setOrganizationInvitationsError('')
  setOrganizationInvitationsSuccess('')

  if (!organizationInvitationEmail.trim() || !organizationInvitationRoleId) {
    setOrganizationInvitationsError('Enter an email address and select a role.')
    return
  }

  setOrganizationInvitationSubmitting(true)

  try {
    await apiRequest('/api/organizations/invitations', {
      method: 'POST',
      body: JSON.stringify({
        email: organizationInvitationEmail.trim(),
        roleId: organizationInvitationRoleId,
        workspaceId: organizationInvitationWorkspaceId || null,
      }),
    })

    setOrganizationInvitationsSuccess('Invitation sent successfully.')
    setOrganizationInvitationEmail('')

    const refreshed = await apiRequest('/api/organizations/invitations')
    setOrganizationInvitations(
      Array.isArray(refreshed?.invitations) ? refreshed.invitations : []
    )
  } catch (error) {
    setOrganizationInvitationsError(
      error.message || 'The invitation could not be sent.'
    )
  } finally {
    setOrganizationInvitationSubmitting(false)
  }
}

async function handleRevokeOrganizationInvitation(invitationId) {
  if (!invitationId || organizationInvitationRevokingId) return

  setOrganizationInvitationsError('')
  setOrganizationInvitationsSuccess('')
  setOrganizationInvitationRevokingId(invitationId)

  try {
    await apiRequest(
      `/api/organizations/invitations/${encodeURIComponent(invitationId)}`,
      { method: 'DELETE' }
    )

    setOrganizationInvitationsSuccess('Invitation revoked.')
    const refreshed = await apiRequest('/api/organizations/invitations')
    setOrganizationInvitations(
      Array.isArray(refreshed?.invitations) ? refreshed.invitations : []
    )
  } catch (error) {
    setOrganizationInvitationsError(
      error.message || 'The invitation could not be revoked.'
    )
  } finally {
    setOrganizationInvitationRevokingId('')
  }
}

async function handleSaveOrganizationEmail(event) {
  event.preventDefault()
  setOrganizationEmailError('')
  setOrganizationEmailSuccess('')

  if (!canManageOrganizationEmail) {
    setOrganizationEmailError('You do not have permission to manage this organisation email account.')
    return
  }

  const providerHosts = {
    GMAIL: 'smtp.gmail.com',
    OUTLOOK: 'smtp.office365.com',
    HOTMAIL: 'smtp.office365.com',
    MSN: 'smtp.office365.com',
    YAHOO: 'smtp.mail.yahoo.com',
    ZOHO: 'smtp.zoho.com',
  }

  if (!organizationEmailSenderAddress.trim() || !organizationEmailSenderName.trim() || !organizationEmailPassword) {
    setOrganizationEmailError('Enter the sender name, sender email and SMTP password.')
    return
  }

  setOrganizationEmailSaving(true)

  try {
    await apiRequest('/api/signing/email-accounts', {
      method: 'POST',
      body: JSON.stringify({
        provider: organizationEmailProvider,
        authMethod: 'APP_PASSWORD',
        senderName: organizationEmailSenderName.trim(),
        senderEmail: organizationEmailSenderAddress.trim(),
        smtpHost: providerHosts[organizationEmailProvider],
        smtpPort: 587,
        useTls: true,
        username: organizationEmailSenderAddress.trim(),
        password: organizationEmailPassword,
        isDefault: organizationEmailDefault,
      }),
    })

    setOrganizationEmailPassword('')
    setOrganizationEmailSuccess('Email account saved. Verify the SMTP connection before sending invitations.')

    const refreshed = await apiRequest('/api/signing/email-accounts')
    setOrganizationEmailAccounts(
      Array.isArray(refreshed?.accounts) ? refreshed.accounts : []
    )
  } catch (error) {
    setOrganizationEmailError(error.message || 'Email account could not be saved.')
  } finally {
    setOrganizationEmailSaving(false)
  }
}

async function handleVerifyOrganizationEmail(accountId) {
  if (!accountId || organizationEmailVerifyingId || !canManageOrganizationEmail) return

  setOrganizationEmailError('')
  setOrganizationEmailSuccess('')
  setOrganizationEmailVerifyingId(accountId)

  try {
    await apiRequest(
      `/api/signing/email-accounts/${encodeURIComponent(accountId)}/verify`,
      { method: 'POST' }
    )

    setOrganizationEmailSuccess('SMTP connection verified. This mailbox is active.')

    const refreshed = await apiRequest('/api/signing/email-accounts')
    setOrganizationEmailAccounts(
      Array.isArray(refreshed?.accounts) ? refreshed.accounts : []
    )
  } catch (error) {
    setOrganizationEmailError(error.message || 'SMTP verification failed.')
    const refreshed = await apiRequest('/api/signing/email-accounts').catch(() => null)
    if (Array.isArray(refreshed?.accounts)) {
      setOrganizationEmailAccounts(refreshed.accounts)
    }
  } finally {
    setOrganizationEmailVerifyingId('')
  }
}

const renderOrganizationManagement = () => {
  const organization = (currentUser?.organizations || []).find(
    item => item.id === selectedOrganizationId
  )
  const workspaces = (currentUser?.workspaces || []).filter(
    item => item.organizationId === selectedOrganizationId
  )

  if (!canManageSelectedOrganization) {
    return (
      <section className="organization-management">
        <h2>Organisation Management</h2>
        <p className="organization-management-muted">
          You do not have organisation administrator access for the selected organisation.
        </p>
      </section>
    )
  }

  const getInvitationStatus = invitation => {
    if (invitation.acceptedAt) return 'Accepted'
    if (invitation.revokedAt) return 'Revoked'
    if (invitation.expiresAt && new Date(invitation.expiresAt).getTime() <= Date.now()) {
      return 'Expired'
    }
    return 'Pending'
  }

  return (
    <section className="organization-management">
      <div className="organization-management-heading">
        <div>
          <h2>Organisation Management</h2>
          <p className="organization-management-muted">
            Manage membership invitations for {organization?.name || 'the selected organisation'}.
          </p>
        </div>
      </div>

      {canManageOrganizationEmail && (
        <div className="organization-management-panel organization-email-panel">
          <h3>Organisation email account</h3>
          <p className="organization-management-muted">
            Configure the mailbox used for organisation invitations and signing notifications.
            Use an app password where your email provider requires one.
          </p>

          <form onSubmit={handleSaveOrganizationEmail}>
            <label className="organization-management-field">
              Email provider
              <select
                value={organizationEmailProvider}
                onChange={event => setOrganizationEmailProvider(event.target.value)}
              >
                <option value="GMAIL">Gmail</option>
                <option value="OUTLOOK">Outlook / Microsoft 365</option>
                <option value="HOTMAIL">Hotmail</option>
                <option value="MSN">MSN</option>
                <option value="YAHOO">Yahoo</option>
                <option value="ZOHO">Zoho</option>
              </select>
            </label>

            <label className="organization-management-field">
              Sender name
              <input
                type="text"
                maxLength={120}
                value={organizationEmailSenderName}
                onChange={event => setOrganizationEmailSenderName(event.target.value)}
                placeholder="DiraFlow"
                required
              />
            </label>

            <label className="organization-management-field">
              Sender email
              <input
                type="email"
                value={organizationEmailSenderAddress}
                onChange={event => setOrganizationEmailSenderAddress(event.target.value)}
                placeholder="team@example.com"
                required
              />
            </label>

            <label className="organization-management-field">
              SMTP username
              <input
                type="email"
                autoComplete="username"
                value={organizationEmailSenderAddress}
                readOnly
                placeholder="Automatically uses sender email"
              />
            </label>

            <label className="organization-management-field">
              App password / SMTP password
              <input
                type="password"
                autoComplete="new-password"
                value={organizationEmailPassword}
                onChange={event => setOrganizationEmailPassword(event.target.value)}
                placeholder="Enter mailbox app password"
                required
              />
            </label>

            <label className="organization-management-field organization-email-default">
              <span>Default sending account</span>
              <input
                type="checkbox"
                checked={organizationEmailDefault}
                onChange={event => setOrganizationEmailDefault(event.target.checked)}
              />
            </label>

            <button type="submit" disabled={organizationEmailSaving}>
              {organizationEmailSaving ? 'Saving…' : 'Save email account'}
            </button>
          </form>

          {organizationEmailLoading ? (
            <p className="organization-management-muted">Loading email accounts…</p>
          ) : organizationEmailAccounts.length === 0 ? (
            <p className="organization-management-muted">No email accounts configured.</p>
          ) : (
            <div className="organization-management-table-wrap">
              <table className="organization-management-table">
                <thead>
                  <tr>
                    <th>Sender</th>
                    <th>Provider</th>
                    <th>Status</th>
                    <th>Default</th>
                    <th>Last tested</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {organizationEmailAccounts.map(account => (
                    <tr key={account.id}>
                      <td>
                        {account.senderName}<br />
                        <span className="organization-management-muted">{account.senderEmail}</span>
                      </td>
                      <td>{account.provider}</td>
                      <td>{account.status === 'ACTIVE' ? 'Active' : 'Pending verification'}</td>
                      <td>{account.isDefault ? 'Yes' : 'No'}</td>
                      <td>
                        {account.lastTestedAt
                          ? new Date(account.lastTestedAt).toLocaleString()
                          : 'Not tested'}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="organization-management-secondary-button"
                          disabled={organizationEmailVerifyingId === account.id}
                          onClick={() => handleVerifyOrganizationEmail(account.id)}
                        >
                          {organizationEmailVerifyingId === account.id ? 'Verifying…' : 'Verify SMTP'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {organizationEmailError && (
        <p className="organization-management-message organization-management-error">
          {organizationEmailError}
        </p>
      )}
      {organizationEmailSuccess && (
        <p className="organization-management-message organization-management-success">
          {organizationEmailSuccess}
        </p>
      )}

      <div className="organization-management-panel">
        <h3>Invite a team member</h3>
        <form onSubmit={handleCreateOrganizationInvitation}>
          <label className="organization-management-field">
            Email address
            <input
              type="email"
              value={organizationInvitationEmail}
              onChange={event => setOrganizationInvitationEmail(event.target.value)}
              placeholder="name@example.com"
              required
            />
          </label>

          <label className="organization-management-field">
            Organisation role
            <select
              value={organizationInvitationRoleId}
              onChange={event => setOrganizationInvitationRoleId(event.target.value)}
              required
            >
              <option value="">Select a role</option>
              {organizationInvitationRoles.map(role => (
                <option key={role.id} value={role.id}>{role.name}</option>
              ))}
            </select>
          </label>

          <label className="organization-management-field">
            Workspace access
            <select
              value={organizationInvitationWorkspaceId}
              onChange={event => setOrganizationInvitationWorkspaceId(event.target.value)}
            >
              <option value="">All active workspaces</option>
              {workspaces.map(workspace => (
                <option key={workspace.id} value={workspace.id}>{workspace.name}</option>
              ))}
            </select>
          </label>

          <button
            type="submit"
            disabled={organizationInvitationSubmitting || organizationInvitationRoles.length === 0}
          >
            {organizationInvitationSubmitting ? 'Sending…' : 'Send invitation'}
          </button>
        </form>
      </div>

      {organizationInvitationsError && (
        <p className="organization-management-message organization-management-error">
          {organizationInvitationsError}
        </p>
      )}
      {organizationInvitationsSuccess && (
        <p className="organization-management-message organization-management-success">
          {organizationInvitationsSuccess}
        </p>
      )}

      <div className="organization-management-panel">
        <h3>Invitations</h3>
        {organizationInvitationsLoading ? (
          <p className="organization-management-muted">Loading invitations…</p>
        ) : organizationInvitations.length === 0 ? (
          <p className="organization-management-muted">No invitations have been created yet.</p>
        ) : (
          <div className="organization-management-table-wrap">
            <table className="organization-management-table">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Workspace</th>
                  <th>Status</th>
                  <th>Expires</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {organizationInvitations.map(invitation => {
                  const status = getInvitationStatus(invitation)
                  return (
                    <tr key={invitation.id}>
                      <td>{invitation.email}</td>
                      <td>{invitation.role?.name || '—'}</td>
                      <td>{invitation.workspace?.name || 'All workspaces'}</td>
                      <td>{status}</td>
                      <td>
                        {invitation.expiresAt
                          ? new Date(invitation.expiresAt).toLocaleDateString()
                          : '—'}
                      </td>
                      <td>
                        {status === 'Pending' ? (
                          <button
                            type="button"
                            className="organization-management-secondary-button"
                            disabled={organizationInvitationRevokingId === invitation.id}
                            onClick={() => handleRevokeOrganizationInvitation(invitation.id)}
                          >
                            {organizationInvitationRevokingId === invitation.id
                              ? 'Revoking…'
                              : 'Revoke'}
                          </button>
                        ) : '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
}
const renderPageContent = () => {
    if (activePage === 'Dashboard') {
      return renderDashboard()
    }

    if (activePage === 'Create') {
      return renderCreate()
    }

    if (activePage === 'Live News') {
      return renderLiveNewsWorkspace()
    }

    if (activePage === 'Usage & Allowance') {
      return renderUsageWorkspace()
    }

    if (activePage === 'AI Presenter') {
      return renderAIPresenter()
    }

    if (activePage === 'Projects') {
      return renderContentCenter()
    }

    if (activePage === 'Production Approval') {
      return renderContentCenter(true)
    }

    if (activePage === 'Podcast / Public Discussion') {
      return renderPodcastWorkspace()
    }

    if (activePage === 'Sophia AI Receptionist') {
      return renderReceptionistWorkspace()
    }

    if (activePage === 'Maurice AI Distribution Agent') {
      return renderDistributionWorkspace()
    }

    if (activePage === 'Media') {
      return renderMediaWorkspace()
    }

    if (activePage === 'Studio Theatre') {
      return renderStudioTheatre()
    }

    if (activePage === 'Documents & Signing') {
      return renderSigningWorkspace()
    }
    if (activePage === 'E-filing') {
      return renderSigningWorkspace({ filingOnly: true })
    }
    if (activePage === 'Actors') {
      return <ActorsWorkspace apiRequest={apiRequest} userPermissions={userPermissions} canManageSelectedOrganization={canManageSelectedOrganization} />
    }

    if (activePage === 'Platform Administration') {
      if (currentUser?.isPlatformAdmin !== true) {
        return (
          <section className="page-placeholder">
            <p className="eyebrow">ACCESS CONTROL</p>
            <h1>Access denied</h1>
            <p>Active platform administrator authority is required to access this workspace.</p>
            <button
              className="primary-button"
              onClick={() => handleNavigation('Dashboard')}
            >
              Back to Dashboard
            </button>
          </section>
        )
      }

      return (
        <section className="page-placeholder">
          <p className="eyebrow">PLATFORM AUTHORITY</p>
          <h1>Platform Administration</h1>
          <p>Live platform-wide totals. No organisation content is exposed in this overview.</p>

          {platformOverviewLoading && !platformOverview && (
            <p role="status">Loading platform overview...</p>
          )}

          {platformOverviewError && (
            <div role="alert">
              <p>{platformOverviewError}</p>
              <button
                className="primary-button"
                type="button"
                onClick={loadPlatformOverview}
                disabled={platformOverviewLoading}
              >
                {platformOverviewLoading ? 'Retrying...' : 'Retry'}
              </button>
            </div>
          )}

          {platformOverview && (
            <div className="platform-overview-grid">
              {[
                {
                  title: 'Organisations',
                  total: platformOverview.organisations.total,
                  items: [
                    ['Active', platformOverview.organisations.active],
                    ['Inactive', platformOverview.organisations.inactive],
                  ],
                },
                {
                  title: 'Workspaces',
                  total: platformOverview.workspaces.total,
                  items: [
                    ['Active', platformOverview.workspaces.active],
                    ['Inactive', platformOverview.workspaces.inactive],
                  ],
                },
                {
                  title: 'Users',
                  total: platformOverview.users.total,
                  items: [
                    ['Active', platformOverview.users.active],
                    ['Inactive', platformOverview.users.inactive],
                  ],
                },
                {
                  title: 'Platform administrators',
                  total: platformOverview.platformAdministrators.total,
                  items: [
                    ['Active', platformOverview.platformAdministrators.active],
                    ['Suspended', platformOverview.platformAdministrators.suspended],
                    ['Revoked', platformOverview.platformAdministrators.revoked],
                  ],
                },
              ].map(group => (
                <article className="platform-overview-card" key={group.title}>
                  <h2>{group.title}</h2>
                  <p className="platform-overview-total">{group.total.toLocaleString()}</p>
                  <dl>
                    {group.items.map(([label, value]) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd>{value.toLocaleString()}</dd>
                      </div>
                    ))}
                  </dl>
                </article>
              ))}
            </div>
          )}

          <button
            className="primary-button"
            type="button"
            onClick={() => handleNavigation('Dashboard')}
          >
            Back to Dashboard
          </button>

        </section>
      )
    }
    if (activePage === 'Organisation Management') {
      return renderOrganizationManagement()
    }

    return renderPlaceholder()
  }

  const renderLanding = () => (
    <div className="public-landing-shell">

      <header className="public-landing-header">
        <button
          type="button"
          className="public-landing-brand"
          onClick={() => setShowLanding(true)}
          aria-label="DiraFlow MediaAI home"
        >
          <img
            src={diraflowLogo}
            alt="DiraFlow MediaAI"
            className="public-landing-logo"
          />

          <span className="public-landing-brand-copy">
            <strong>DiraFlow</strong>
            <span>MediaAI</span>
          </span>
        </button>

        <nav className="public-landing-nav" aria-label="Public navigation">
          <button type="button" onClick={() => document.querySelector(".public-landing-shell section")?.scrollIntoView({ behavior: "smooth", block: "start" })}>Product</button>
          <button type="button" onClick={() => document.querySelector(".landing-capabilities-section")?.scrollIntoView({ behavior: "smooth", block: "start" })}>Capabilities</button>
          <button type="button" onClick={() => document.querySelector(".landing-process-section")?.scrollIntoView({ behavior: "smooth", block: "start" })}>How It Works</button>
          <button type="button" onClick={() => document.querySelector(".landing-cta-section")?.scrollIntoView({ behavior: "smooth", block: "start" })}>Benefits</button>
        </nav>

        <div className="public-landing-actions">
          <button
            type="button"
            className="landing-signin"
            onClick={() => setShowLanding(false)}
          >
            Sign In
          </button>

          <button
            type="button"
            className="landing-primary-button landing-header-cta"
            onClick={() => setShowLanding(false)}
          >
            Get Started
          </button>
        </div>
      </header>

      <main className="public-landing-main">

        <section className="landing-hero">
          <div className="landing-hero-copy">

            <div className="landing-status-pill">
              <span className="landing-status-dot" />
              AI-powered business communication and media production
            </div>

            <p className="landing-eyebrow">
              CREATE | COMMUNICATE | PRODUCE | DISTRIBUTE | MONETISE
            </p>

            <h1>
              Less time managing distractions.
              <span> More time creating value.</span>
            </h1>

            <p className="landing-hero-text">
              DiraFlow MediaAI brings together AI Receptionist workflows,
              podcast and public-discussion production, digital presenters,
              voice tools and content distribution workflows. Help protect
              productive time, streamline production and prepare content
              for the audiences that matter.
            </p>

            <div className="landing-hero-actions">
              <button
                type="button"
                className="landing-primary-button landing-hero-button"
                onClick={() => setShowLanding(false)}
              >
                Get Started
                <span aria-hidden="true">&#8594;</span>
              </button>

              <button
                type="button"
                className="landing-secondary-button"
                onClick={() => setShowLanding(false)}
              >
                Sign In
              </button>
            </div>

            <div className="landing-trust-row">
              <span>Built for modern businesses</span>
              <span className="landing-trust-divider" />
              <span>AI-assisted workflows</span>
              <span className="landing-trust-divider" />
              <span>One connected workspace</span>
            </div>
          </div>

          <div className="landing-hero-visual">

            <div className="landing-glow landing-glow-one" />
            <div className="landing-glow landing-glow-two" />

            <div className="landing-visual-card">

              <div className="landing-visual-top">
                <div>
                  <span className="landing-visual-kicker">
                    DIRAFLOW MEDIAAI
                  </span>
                  <strong>Command Center</strong>
                </div>

                <span className="landing-live-badge">
                  <span />
                  Live
                </span>
              </div>

              <div className="landing-visual-body">

                <div className="landing-dashboard-heading">
                  <div>
                    <span>Business visibility</span>
                    <strong>Content performance</strong>
                  </div>

                  <span className="landing-dashboard-period">
                    This cycle
                  </span>
                </div>

                <div className="landing-dashboard-chart">
                  <div className="landing-chart-grid">
                    <span />
                    <span />
                    <span />
                    <span />
                  </div>

                  <div className="landing-chart-line">
                    <i />
                    <i />
                    <i />
                    <i />
                    <i />
                    <i />
                    <i />
                  </div>
                </div>

                <div className="landing-dashboard-metrics">

                  <div className="landing-metric-card">
                    <span>Content</span>
                    <strong>128</strong>
                    <small>Created</small>
                  </div>

                  <div className="landing-metric-card">
                    <span>Published</span>
                    <strong>84</strong>
                    <small>Across channels</small>
                  </div>

                  <div className="landing-metric-card">
                    <span>Visibility</span>
                    <strong>+42%</strong>
                    <small>Performance trend</small>
                  </div>

                </div>

                <div className="landing-workflow-card">
                  <div className="landing-workflow-icon">AI</div>

                  <div>
                    <span>AI workflow</span>
                      <strong>Idea &#8594; Media &#8594; Audience</strong>
                  </div>

                      <span className="landing-workflow-arrow">&#8594;</span>
                </div>

              </div>
            </div>

            <div className="landing-floating-card landing-floating-ai">
              <span className="landing-floating-icon">AI</span>
              <div>
                <strong>AI Presenter</strong>
                <span>Ready for review</span>
              </div>
              <span className="landing-floating-check">&#10003;</span>
            </div>

            <div className="landing-floating-card landing-floating-news">
              <span className="landing-news-dot" />
              <div>
                <strong>Live News</strong>
                <span>New briefing available</span>
              </div>
            </div>

          </div>
        </section>

        <section className="landing-section landing-capabilities-section">
          <div className="landing-section-heading">
            <p className="landing-eyebrow">
              WHAT DIRAFLOW CAN DO
            </p>

            <h2>
              One platform for business content, conversations and communication.
            </h2>

            <p>
              Create, communicate and produce with tools designed to protect
              productive time, support creators and organise business media
              workflows in one workspace.
            </p>
          </div>

          <div className="landing-capability-grid">

            <article className="landing-capability-card">
              <span>01</span>
              <img className="landing-capability-image" src={podcastDiscussionImage} alt="Professionals recording a podcast and public discussion" loading="lazy" />
              <h3>AI Podcast &amp; Public Discussion</h3>
              <p>
                Develop interviews, podcasts, panels and roundtables.
                Built for bloggers, podcasters, publishers and content
                creators who want to plan engaging conversations.
              </p>
            </article>

            <article className="landing-capability-card">
              <span>02</span>
              <img className="landing-capability-image" src={aiReceptionistImage} alt="Professional AI receptionist workspace" loading="lazy" />
              <h3>AI Receptionist</h3>
              <p>
                Organise routine enquiries, capture requests and route work
                to the right team, helping executives and production teams
                reduce avoidable interruptions during busy periods.
              </p>
            </article>

            <article className="landing-capability-card">
              <span>03</span>
              <img className="landing-capability-image" src={creatorStudioImage} alt="Creative team producing digital content" loading="lazy" />
              <h3>Creator &amp; Content Studio</h3>
              <p>
                Turn briefs and ideas into scripts, articles, social content
                and business communications through structured creation
                and review workflows.
              </p>
            </article>

            <article className="landing-capability-card">
              <span>04</span>
              <img className="landing-capability-image" src={presenterVoiceImage} alt="Digital presenter and voice production" loading="lazy" />
              <h3>AI Presenter &amp; Voice</h3>
              <p>
                Prepare presenter-led content with selected voices,
                approved scripts and multilingual options, subject to
                available voice and production capabilities.
              </p>
            </article>

            <article className="landing-capability-card">
              <span>05</span>
              <img className="landing-capability-image" src={liveNewsImage} alt="Team preparing news and business communications" loading="lazy" />
              <h3>Live News &amp; Communication</h3>
              <p>
                Organise relevant information into structured news-style
                briefings and presentations, with appropriate review
                before publication.
              </p>
            </article>

            <article className="landing-capability-card">
              <span>06</span>
              <img className="landing-capability-image" src={voiceMediaImage} alt="Voice recording and media asset production" loading="lazy" />
              <h3>Voice &amp; Media Assets</h3>
              <p>
                Manage voice options and media assets to support consistent,
                brand-ready communication and production workflows.
              </p>
            </article>

            <article className="landing-capability-card">
              <span>07</span>
              <img className="landing-capability-image" src={licensedTalentImage} alt="Professional talent collaborating on a media project" loading="lazy" />
              <h3>Licensed Talent Marketplace</h3>
              <p>
                Select talent for permitted project uses. Each use of a
                person's image, voice or digital likeness must follow
                applicable consent and licence terms.
              </p>
            </article>

            <article className="landing-capability-card">
              <span>08</span>
              <img className="landing-capability-image" src={distributionAgentImage} alt="Digital content distribution workflow" loading="lazy" />
              <h3>Distribution Agent</h3>
              <span className="landing-capability-status">In development</span>
              <p>
                Planned workflows for scheduling content, setting repeat
                intervals and tracking delivery status. External publishing
                depends on completed channel integrations.
              </p>
            </article>

            <article className="landing-capability-card">
              <span>09</span>
              <img className="landing-capability-image" src={royaltyManagementImage} alt="Media project revenue and royalty planning" loading="lazy" />
              <h3>Monetisation &amp; Royalty Management</h3>
              <span className="landing-capability-status">Planned</span>
              <p>
                Planned visibility into project revenue allocation, talent
                royalties, platform fees and payment status, supported by
                clear records and agreed project terms.
              </p>
            </article>

            <article className="landing-capability-card">
              <span>10</span>
              <img className="landing-capability-image" src={analyticsPerformanceImage} alt="Business media analytics and performance review" loading="lazy" />
              <h3>Analytics &amp; Performance</h3>
              <p>
                Review available performance information and use insights
                to guide future content and communication decisions.
              </p>
            </article>

          </div>
        </section>
<section className="landing-section landing-process-section">

          <div className="landing-section-heading">
            <p className="landing-eyebrow">
              THE USER JOURNEY
            </p>

            <h2>
              From your first idea to better business communication.
            </h2>

            <p>
              Follow a clear workflow whether you are creating media,
              planning a discussion or configuring a receptionist.
            </p>
          </div>

          <div className="landing-process-grid">

            <div className="landing-process-card">
              <strong>01</strong>
              <span>Choose Your Goal</span>
              <p>
                Start with content creation, an AI presentation, a podcast
                or public discussion, or a receptionist workflow.
              </p>
            </div>

            <div className="landing-process-card">
              <strong>02</strong>
              <span>Configure</span>
              <p>
                Add your brief, script, brand requirements, language,
                presenter or persona, and relevant workflow instructions.
              </p>
            </div>

            <div className="landing-process-card">
              <strong>03</strong>
              <span>Create or Prepare</span>
              <p>
                Develop media and discussion plans, or define receptionist
                greetings, enquiry categories and routing rules.
              </p>
            </div>

            <div className="landing-process-card">
              <strong>04</strong>
              <span>Review and Approve</span>
              <p>
                Check accuracy, brand standards, permissions and applicable
                digital-persona licences before proceeding.
              </p>
            </div>

            <div className="landing-process-card">
              <strong>05</strong>
              <span>Publish or Connect</span>
              <p>
                Prepare approved content for distribution, or connect and
                activate supported receptionist channels when available.
              </p>
            </div>

            <div className="landing-process-card">
              <strong>06</strong>
              <span>Measure and Improve</span>
              <p>
                Review available performance data, enquiry records and
                feedback to improve your next communication cycle.
              </p>
            </div>

          </div>
        </section>

        <section className="landing-section landing-ceo-section">
          <div className="landing-ceo-panel">
            <p className="landing-eyebrow">A MESSAGE FROM THE CEO</p>
            <h2>A more connected way to communicate, create and grow.</h2>

            <p>
              DiraFlow MediaAI is being developed to help businesses,
              entrepreneurs, creators and media professionals communicate
              consistently, produce professional content and organise
              important workflows in one digital environment.
            </p>

            <p>
              Our vision is to make effective business communication and
              media production more accessible. By bringing together AI
              presentation experiences, content workflows, podcast concepts
              and distribution planning, we aim to help organisations spend
              less time coordinating fragmented processes and more time
              creating value.
            </p>

            <div className="landing-ceo-language-block">
              <h3>Designed for international audiences</h3>
              <p>
                The DiraFlow AI Presenter is designed around nine languages:
                English, French, Spanish, Portuguese, Swahili, Arabic, Hausa,
                Yoruba and Igbo. English language variants include UK and US
                English. This multilingual direction is intended to serve
                diverse audiences, with availability dependent on the relevant
                generation services and integrations.
              </p>
              <div className="landing-ceo-language-list">
                <span>English (UK / US)</span>
                <span>French</span>
                <span>Spanish</span>
                <span>Portuguese</span>
                <span>Swahili</span>
                <span>Arabic</span>
                <span>Hausa</span>
                <span>Yoruba</span>
                <span>Igbo</span>
              </div>
            </div>

            <p>
              Built by Lewisham Multi Solutions Limited, DiraFlow MediaAI
              will continue to evolve through customer feedback, responsible
              innovation and the delivery of dependable services. Our guiding
              principle is simple: understand the need, innovate thoughtfully,
              deliver practical value and scale what works.
            </p>

            <div className="landing-ceo-signature">
              <strong>Frederick Ogwu</strong>
              <span>Founder &amp; CEO</span>
              <span>Lewisham Multi Solutions Limited</span>
              <span>Understand &#8226; Innovate &#8226; Deliver &#8226; Scale</span>
            </div>
          </div>
        </section>
        <section className="landing-cta-section">

          <div className="landing-cta-orb landing-cta-orb-one" />
          <div className="landing-cta-orb landing-cta-orb-two" />

          <div className="landing-cta-content">
            <p className="landing-eyebrow">
              READY TO GET STARTED?
            </p>

            <h2>
              Make your business more visible, consistent and ready to
              communicate.
            </h2>

            <p>
              Bring your ideas, content and communication workflows together
              in DiraFlow MediaAI.
            </p>

            <button
              type="button"
              className="landing-primary-button landing-cta-button"
              onClick={() => setShowLanding(false)}
            >
              Enter DiraFlow MediaAI
              <span aria-hidden="true">&#8594;</span>
            </button>
          </div>

        </section>

      </main>

      <footer className="public-landing-footer">

        <div className="landing-footer-brand">
          <img
            src={diraflowLogo}
            alt="DiraFlow MediaAI"
            className="landing-footer-diraflow-logo"
          />

          <div>
            <strong>DiraFlow MediaAI</strong>
            <span>
              AI-powered business visibility and communication.
            </span>
          </div>
        </div>

        <div className="landing-footer-powered">

          <span className="landing-powered-label">
            Powered by
          </span>

          <img
            src={lewishamLogo}
            alt="Lewisham Multi Solutions Limited"
            className="landing-footer-lewisham-logo"
          />

          <strong>
            Lewisham Multi Solutions Limited
          </strong>

        </div>

      </footer>

    </div>
  )
  const handlePasswordResetRequest = async (event) => {
    event.preventDefault()
    setAuthError('')
    setAuthNotice('')

    const email = loginForm.email.trim().toLowerCase()

    if (!email) {
      setAuthError('Enter the email address associated with your DiraFlow account.')
      return
    }

    setResetSubmitting(true)

    try {
      const response = await fetch(
        `${API_BASE_URL}/api/auth/password-reset/request`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        }
      )

      const payload = await response.json().catch(() => ({}))

      if (!response.ok) {
        throw new Error(payload.message || 'Unable to process the password-reset request.')
      }

      setAuthNotice(
        payload.message ||
        'If an account exists for that email address, password-reset instructions will be sent.'
      )
      setAuthMode('login')
    } catch (error) {
      setAuthError(error.message || 'Unable to request a password reset.')
    } finally {
      setResetSubmitting(false)
    }
  }

  const handlePasswordResetConfirm = async (event) => {
    event.preventDefault()
    setAuthError('')
    setAuthNotice('')

    if (!resetToken) {
      setAuthError('This password-reset link is missing its token. Request a new link.')
      return
    }

    if (resetPassword.length < 8) {
      setAuthError('Your new password must contain at least 8 characters.')
      return
    }

    if (new TextEncoder().encode(resetPassword).length > 72) {
      setAuthError('Your password is too long. Use no more than 72 UTF-8 bytes.')
      return
    }

    if (resetPassword !== resetPasswordConfirm) {
      setAuthError('The password and confirmation do not match.')
      return
    }

    setResetSubmitting(true)

    try {
      const response = await fetch(
        `${API_BASE_URL}/api/auth/password-reset/confirm`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token: resetToken,
            password: resetPassword,
          }),
        }
      )

      const payload = await response.json().catch(() => ({}))

      if (!response.ok) {
        throw new Error(payload.message || 'Unable to reset your password.')
      }

      setResetPassword('')
      setResetPasswordConfirm('')
      setResetToken('')
      setAuthError('')
      setAuthNotice('Your DiraFlow password has been reset. Sign in using your email and new password.')
      setAuthMode('login')
      window.history.replaceState({}, '', '/')
    } catch (error) {
      setAuthError(error.message || 'Unable to reset your password.')
    } finally {
      setResetSubmitting(false)
    }
  }

  const renderPasswordResetRequest = () => (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="auth-brand">
          <img src={diraflowLogo} alt="DiraFlow" className="auth-logo" />
          <div>
            <strong>DiraFlow</strong>
            <span>MediaAI</span>
          </div>
        </div>

        <div className="auth-heading">
          <p className="eyebrow">ACCOUNT RECOVERY</p>
          <h1>Reset your password</h1>
          <p>Enter your DiraFlow account email address. We will send a password-reset link if an account exists.</p>
        </div>

        <form className="auth-form" onSubmit={handlePasswordResetRequest}>
          <div className="auth-field">
            <label htmlFor="reset-request-email">Email address</label>
            <input
              id="reset-request-email"
              type="email"
              value={loginForm.email}
              onChange={(event) =>
                setLoginForm((current) => ({
                  ...current,
                  email: event.target.value,
                }))
              }
              placeholder="you@example.com"
              autoComplete="email"
              required
              disabled={resetSubmitting}
            />
          </div>

          {authError && <div className="auth-error">{authError}</div>}

          <button type="submit" className="auth-submit" disabled={resetSubmitting}>
            {resetSubmitting ? 'Sending...' : 'Send reset link'}
          </button>
        </form>

        <button
          type="button"
          className="auth-back-home"
          onClick={() => {
            setAuthError('')
            setAuthNotice('')
            setAuthMode('login')
          }}
        >
          Back to sign in
        </button>
      </div>
    </div>
  )

  const renderPasswordResetConfirm = () => (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="auth-brand">
          <img src={diraflowLogo} alt="DiraFlow" className="auth-logo" />
          <div>
            <strong>DiraFlow</strong>
            <span>MediaAI</span>
          </div>
        </div>

        <div className="auth-heading">
          <p className="eyebrow">ACCOUNT RECOVERY</p>
          <h1>Choose a new password</h1>
          <p>Enter and confirm the new password for your DiraFlow account.</p>
        </div>

        <form className="auth-form" onSubmit={handlePasswordResetConfirm}>
          <div className="auth-field">
            <label htmlFor="reset-new-password">New password</label>
            <input
              id="reset-new-password"
              type="password"
              value={resetPassword}
              onChange={(event) => setResetPassword(event.target.value)}
              placeholder="At least 8 characters"
              autoComplete="new-password"
              required
              disabled={resetSubmitting}
            />
          </div>

          <div className="auth-field">
            <label htmlFor="reset-confirm-password">Confirm new password</label>
            <input
              id="reset-confirm-password"
              type="password"
              value={resetPasswordConfirm}
              onChange={(event) => setResetPasswordConfirm(event.target.value)}
              placeholder="Enter the new password again"
              autoComplete="new-password"
              required
              disabled={resetSubmitting}
            />
          </div>

          {authError && <div className="auth-error">{authError}</div>}

          <button type="submit" className="auth-submit" disabled={resetSubmitting}>
            {resetSubmitting ? 'Resetting password...' : 'Reset password'}
          </button>
        </form>

        <button
          type="button"
          className="auth-back-home"
          onClick={() => {
            setAuthError('')
            setAuthMode('reset-request')
          }}
        >
          Request another reset link
        </button>
      </div>
    </div>
  )
  const renderLogin = () => (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="auth-brand">
          <img
            src={diraflowLogo}
            alt="DiraFlow MediaAI"
            className="auth-logo"
          />

          <div>
            <strong>DiraFlow</strong>
            <span>MediaAI</span>
          </div>
        </div>

        <div className="auth-heading">
          <p className="eyebrow">
            DIRAFLOW MEDIAAI
          </p>

          <h1>Welcome back</h1>

          <p>
            Sign in to access your MediaAI Command Center.
          </p>
        </div>

        {authNotice && (
          <div className="auth-error">
            {authNotice}
          </div>
        )}

        {invitationToken && (
          <div className="auth-error">
            You have an organisation invitation. Sign in using the exact email address that received the invitation.
          </div>
        )}

        <form
          className="auth-form"
          onSubmit={handleLogin}
        >
          <div className="auth-field">
            <label htmlFor="login-email">
              Email address
            </label>

            <input
              id="login-email"
              type="email"
              value={loginForm.email}
              onChange={(event) =>
                setLoginForm((current) => ({
                  ...current,
                  email: event.target.value,
                }))
              }
              placeholder="you@example.com"
              autoComplete="email"
              autoFocus
              disabled={loginSubmitting}
            />
          </div>

          <div className="auth-field">
            <label htmlFor="login-password">
              Password
            </label>

            <input
              id="login-password"
              type="password"
              value={loginForm.password}
              onChange={(event) =>
                setLoginForm((current) => ({
                  ...current,
                  password: event.target.value,
                }))
              }
              placeholder="Enter your password"
              autoComplete="current-password"
              disabled={loginSubmitting}
            />
          </div>

          {authError && (
            <div className="auth-error">
              {authError}
            </div>
          )}

          <button
            type="submit"
            className="auth-submit"
            disabled={loginSubmitting}
          >
            {loginSubmitting
              ? 'Signing in...'
              : 'Sign In'}
          </button>
        </form>

        <button
          type="button"
          className="auth-back-home"
          onClick={() => {
            setAuthError('')
            setAuthNotice('')
            setAuthMode('reset-request')
          }}
        >
          Forgot password?
        </button>

        <button
          type="button"
          className="auth-back-home"
          onClick={() => {
            setAuthError('')
            setAuthMode('signup')
          }}
        >
          New to DiraFlow? Create an account
        </button>

        <button
          type="button"
          className="auth-back-home"
          onClick={() => {
            setAuthError('')
            setShowLanding(true)
          }}
        >
          Back to home
        </button>
        <div className="auth-footer">
          <span>
            DiraFlow MediaAI | v1.0
          </span>

          <span>
            Powered by Lewisham Multi Solutions Limited
          </span>
        </div>
      </div>
    </div>
  )

  if (authLoading) {
    return (
      <div className="auth-loading">
        <img
          src={diraflowLogo}
          alt="DiraFlow MediaAI"
          className="auth-loading-logo"
        />

        <p>Loading DiraFlow MediaAI...</p>
      </div>
    )
  }

  const renderSignup = () => (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="auth-brand">
          <img
            src={diraflowLogo}
            alt="DiraFlow MediaAI"
            className="auth-logo"
          />
          <div>
            <strong>DiraFlow</strong>
            <span>MediaAI</span>
          </div>
        </div>

        <div className="auth-heading">
          <p className="eyebrow">DIRAFLOW MEDIAAI</p>
          <h1>Create your account</h1>
          <p>Create your organization and access your MediaAI Command Center.</p>
        </div>

        <form className="auth-form" onSubmit={handleRegister}>
          <div className="auth-field">
            <label htmlFor="signup-first-name">First name</label>
            <input id="signup-first-name" value={signupForm.firstName}
              onChange={(event) => setSignupForm((current) => ({ ...current, firstName: event.target.value }))}
              autoComplete="given-name" required disabled={registrationSubmitting} />
          </div>

          <div className="auth-field">
            <label htmlFor="signup-last-name">Last name</label>
            <input id="signup-last-name" value={signupForm.lastName}
              onChange={(event) => setSignupForm((current) => ({ ...current, lastName: event.target.value }))}
              autoComplete="family-name" required disabled={registrationSubmitting} />
          </div>

          <div className="auth-field">
            <label htmlFor="signup-email">Email address</label>
            <input id="signup-email" type="email" value={signupForm.email}
              onChange={(event) => setSignupForm((current) => ({ ...current, email: event.target.value }))}
              autoComplete="email" required disabled={registrationSubmitting} />
          </div>

          <div className="auth-field">
            <label htmlFor="signup-password">Password</label>
            <input id="signup-password" type="password" value={signupForm.password}
              onChange={(event) => setSignupForm((current) => ({ ...current, password: event.target.value }))}
              autoComplete="new-password" minLength={8} required disabled={registrationSubmitting} />
          </div>

          <div className="auth-field">
            <label htmlFor="signup-confirm-password">Confirm password</label>
            <input id="signup-confirm-password" type="password" value={signupForm.confirmPassword}
              onChange={(event) => setSignupForm((current) => ({ ...current, confirmPassword: event.target.value }))}
              autoComplete="new-password" minLength={8} required disabled={registrationSubmitting} />
          </div>

          {authError && <div className="auth-error">{authError}</div>}

          <button type="submit" className="auth-submit" disabled={registrationSubmitting}>
            {registrationSubmitting ? 'Creating account...' : 'Create account'}
          </button>
        </form>

        <button type="button" className="auth-back-home" onClick={() => {
          setAuthError('')
          setAuthMode('login')
        }}>
          Already have an account? Sign in
        </button>
      </div>
    </div>
  )
  if (invitationToken && currentUser) {
    const invitationAccepted = invitationStatus === 'accepted'

    return (
      <div className="auth-shell">
        <div className="auth-card">
          <div className="auth-heading">
            <p className="eyebrow">ORGANISATION INVITATION</p>
            <h1>
              {invitationAccepted ? 'Invitation accepted' : 'Switch account to continue'}
            </h1>
            <p>
              {invitationAccepted
                ? 'Your organisation membership and invited role have been activated.'
                : `You are currently signed in as ${currentUser.email}. Sign out, then sign in using the email address that received this invitation.`}
            </p>
          </div>

          <button
            type="button"
            className="auth-submit"
            onClick={() => {
              if (invitationAccepted) {
                setInvitationToken('')
                setInvitationStatus('')
                setActivePage('Dashboard')
              } else {
                handleLogout()
                setShowLanding(false)
                setAuthMode('login')
                setAuthError('')
              }
            }}
          >
            {invitationAccepted ? 'Continue to DiraFlow' : 'Sign out and switch account'}
          </button>
        </div>
      </div>
    )
  }

  if (!currentUser) {
    if (showLanding) {
      return renderLanding()
    }

    if (authMode === 'signup') return renderSignup()
    if (authMode === 'reset-request') return renderPasswordResetRequest()
    if (authMode === 'reset-confirm') return renderPasswordResetConfirm()
    return renderLogin()
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${isWorkspaceContextOpen ? "sidebar--context-open" : ""}`}>
        <div className="brand">
          <img
            src={diraflowLogo}
            alt="DiraFlow MediaAI"
            className="diraflow-logo"
          />

          <span className="brand-product">
            MediaAI
          </span>
        </div>

        <div className="workspace-selector">
          <div className="workspace-avatar">
            <img
              src={diraflowLogo}
              alt="DiraFlow"
              className="workspace-avatar-logo"
            />
          </div>

            <button
            type="button"
            className="workspace-context-toggle"
            aria-label={isWorkspaceContextOpen ? "Close organisation and workspace selector" : "Show organisation and workspace selector"}
            aria-expanded={isWorkspaceContextOpen}
            aria-controls="workspace-context-controls"
            onClick={() => setIsWorkspaceContextOpen(open => !open)}
          >
            {isWorkspaceContextOpen ? "Close" : "Switch"}
          </button>

          <div className="workspace-info" id="workspace-context-controls">
            <label htmlFor="active-organization">Organisation</label>
            <select
              id="active-organization"
              value={selectedOrganizationId}
              onChange={event => { handleOrganizationContextChange(event.target.value); setIsWorkspaceContextOpen(false) }}
            >
              <option value="">Select organisation</option>
              {(currentUser?.organizations || []).map(organization => (
                <option key={organization.id} value={organization.id}>
                  {organization.name}
                </option>
              ))}
            </select>

            <label htmlFor="active-workspace">Workspace</label>
            <select
              id="active-workspace"
              value={selectedWorkspaceId}
              disabled={!selectedOrganizationId}
              onChange={event => { handleWorkspaceContextChange(event.target.value); setIsWorkspaceContextOpen(false) }}
            >
              <option value="">Select workspace</option>
              {(currentUser?.workspaces || [])
                .filter(workspace =>
                  !workspace.organizationId ||
                  workspace.organizationId === selectedOrganizationId
                )
                .map(workspace => (
                  <option key={workspace.id} value={workspace.id}>
                    {workspace.name}
                  </option>
                ))}
            </select>
          </div>
        </div>

        <nav className="navigation">
          <p className="nav-label">
            WORKSPACE
          </p>

          {navigation
            .filter(item => {
              if (item.label === 'Documents & Signing' || item.label === 'E-filing') {
                return Boolean((currentUser?.organizations || []).some(organization => organization.id === selectedOrganizationId))
              }
              if (item.label === 'Production Approval') {
                const assignments = Array.isArray(currentUser?.roleAssignments) ? currentUser.roleAssignments : []
                const approvalRoles = ['Approver', 'Organization Manager', 'Social Media Manager']
                const hasScopedRole = assignments.some(assignment =>
                  assignment.organizationId === selectedOrganizationId &&
                  (assignment.workspaceId == null || assignment.workspaceId === selectedWorkspaceId) &&
                  approvalRoles.includes(assignment.roleName)
                )
                const selectedOrganization = (currentUser?.organizations || []).find(organization => organization.id === selectedOrganizationId)
                const isOwnerAdmin = assignments.some(assignment =>
                  assignment.organizationId === selectedOrganizationId &&
                  assignment.workspaceId == null &&
                  assignment.roleName === 'Organization Admin' &&
                  assignment.isOrganizationAdmin === true &&
                  selectedOrganization?.businessOwnerUserId === currentUser?.id
                )
                return scopedContentPermissions.includes('production.approve') && (hasScopedRole || isOwnerAdmin)
              }
              if (item.label === 'Actors') {
                return userPermissions.includes('actors.read')
              }

              if (item.label === 'Organisation Management') {
                return canManageSelectedOrganization
              }

              return true
            })
            .map((item) => (
            <button
              key={item.label}
              className={`nav-item ${
                activePage === item.label
                  ? 'active'
                  : ''
              }`}
              onClick={() =>
                handleNavigation(item.label)
              }
            >
              <span className="nav-icon">
                <SidebarIcon name={item.icon} />
              </span>

              <span>{item.displayLabel || item.label}</span>
            </button>
          ))}
        </nav>

        {currentUser?.isPlatformAdmin === true && (
          <nav className="navigation platform-navigation">
            <p className="nav-label">PLATFORM</p>
            <button
              type="button"
              className={`nav-item ${
                activePage === 'Platform Administration' ? 'active' : ''
              }`}
              onClick={() => handleNavigation('Platform Administration')}
            >
              <span className="nav-icon">
                <SidebarIcon name="organization" />
              </span>
              <span>Platform Administration</span>
            </button>
          </nav>
        )}

        <div className="sidebar-bottom">
          <button
            className={`nav-item ${
              activePage === 'Settings'
                ? 'active'
                : ''
            }`}
            onClick={() =>
              handleNavigation('Settings')
            }
          >
            <span className="nav-icon">
              &#x2699;
            </span>

            <span>Settings</span>
          </button>

          <div className="lms-brand">
            <span className="powered-by">
              Powered by
            </span>

            <img
              src={lewishamLogo}
              alt="Lewisham Multi Solutions Limited"
              className="lms-logo"
            />
          </div>

          <div className="sidebar-version">
            DiraFlow MediaAI | v1.0
          </div>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div className="breadcrumb">
            <span>DiraFlow MediaAI</span>

            <span>/</span>

            <strong>
              {activePage === 'Projects'
                ? 'Content'
                : activePage}
            </strong>
          </div>

          <div className="topbar-actions">
            <button
              className="icon-button"
              title="Notifications"
            >
              !</button>

                    <div className="user-profile">
            <div className="user-avatar">
              {(
                `${currentUser?.firstName || ''}${currentUser?.lastName || ''}`
              )
                .trim()
                .split(/\s+/)
                .map((part) => part.charAt(0))
                .join('')
                .slice(0, 2)
                .toUpperCase() || 'U'}
            </div>

            <div className="user-details">
              <strong>
                {currentUser?.firstName || 'User'}{' '}
                {currentUser?.lastName || ''}
              </strong>

              <span>
                {currentUser?.email || 'Authenticated User'}
              </span>
            </div>

            <button
              type="button"
              className="logout-button"
              onClick={handleLogout}
              title="Sign out"
            >
              Logout
            </button>
          </div>
          </div>
        </header>

        <div className="content-area">
          {renderPageContent()}
        </div>
      </main>
    </div>
  )
}

function MetricCard({ label, value, icon }) {
  return (
    <div className="metric-card">
      <div className="metric-icon">
        {icon}
      </div>

      <div className="metric-copy">
        <span>{label}</span>
        <strong>{value}</strong>
      </div>
    </div>
  )
}

function ContentDetailPanel({
  content,
  currentUser,
  contextPermissions = [],
  selectedOrganizationId,
  selectedWorkspaceId,
  productionStatus,
  productionStatusLoading,
  isSendingToProduction,
  productionDurationMinutes,
  onProductionDurationChange,
  productionCommercialAssets,
  productionCommercialAssetIds,
  commercialAssetsLoading,
  commercialAssetsError,
  onClose,
  onAction,
}) {
  if (!content) {
    return (
      <aside className="content-detail-panel content-detail-empty">
        <div className="detail-empty-icon">CD</div>

        <h3>Select content</h3>

        <p>
          Select an item from the content library
          to inspect its lifecycle and available
          actions.
        </p>
      </aside>
    )
  }


  const userPermissions = contextPermissions

  const canSubmit =
    content.status === 'DRAFT' &&
    userPermissions.includes('content.create')

  const productionWords = (content.body || '').trim().split(/\s+/).filter(Boolean).length
  const productionProgrammeSeconds =
    Number(productionDurationMinutes) * 60
  const productionCommercialSeconds = productionCommercialAssets.reduce(
    (total, asset) => total + Number(asset.durationSeconds || 0),
    0
  )
  const estimatedFinalRuntimeSeconds =
    productionProgrammeSeconds + productionCommercialSeconds
  const advertisementSelectionReady =
    productionCommercialAssetIds.length === 0 ||
    (
      !commercialAssetsLoading &&
      !commercialAssetsError &&
      productionCommercialAssets.length === productionCommercialAssetIds.length
    )
  const productionCommercialPolicy = getMacusCommercialPolicy(
    productionProgrammeSeconds,
    productionCommercialAssetIds.length,
    productionCommercialSeconds
  )
  const productionCommercialPolicyReady =
    advertisementSelectionReady && productionCommercialPolicy.valid
  const mediaReady = (content.mediaAssets || []).every(
    (asset) => asset.status === 'AVAILABLE'
  )
  const readyForProduction =
    content.status === 'APPROVED' &&
    ['SCRIPT', 'VIDEO'].includes(content.type) &&
    Number.isInteger(productionProgrammeSeconds) &&
    productionProgrammeSeconds >= 60 &&
    productionProgrammeSeconds <= 45 * 60 &&
    productionCommercialPolicyReady &&
    productionWords > 0 &&
    mediaReady

  const selectedOrganization = (currentUser?.organizations || []).find(
    organization => organization.id === selectedOrganizationId
  )
  const productionRoleNames = [
    'Approver',
    'Organization Manager',
    'Social Media Manager',
  ]
  const roleAssignments = Array.isArray(currentUser?.roleAssignments)
    ? currentUser.roleAssignments
    : []
  const hasProductionApprovalRole = roleAssignments.some(
    assignment =>
      assignment.organizationId === selectedOrganizationId &&
      (assignment.workspaceId == null ||
        assignment.workspaceId === selectedWorkspaceId) &&
      productionRoleNames.includes(assignment.roleName)
  )
  const hasOwnerAdminAuthority = roleAssignments.some(
    assignment =>
      assignment.organizationId === selectedOrganizationId &&
      assignment.roleName === 'Organization Admin' &&
      assignment.isOrganizationAdmin === true &&
      selectedOrganization?.businessOwnerUserId === currentUser?.id
  )
  const canApproveProduction =
    content.status === 'APPROVED' &&
    userPermissions.includes('production.approve') &&
    (hasProductionApprovalRole || hasOwnerAdminAuthority)

  const canReview =
    content.status === 'IN_REVIEW' &&
    !content.reviewedById &&
    userPermissions.includes('content.review')

  const canApprove =
    content.status === 'IN_REVIEW' &&
    Boolean(content.reviewedById) &&
    userPermissions.includes('content.approve')

  const canPublish =
    content.status === 'APPROVED' &&
    userPermissions.includes('content.publish')

  return (
    <aside className="content-detail-panel">
      <div className="detail-header">
        <div>
          <p className="detail-eyebrow">
            CONTENT ASSET
          </p>

          <h2>{content.title}</h2>
        </div>

        <button
          className="detail-close"
          onClick={onClose}
          title="Close"
        >
          |
        </button>
      </div>

      <div className="detail-status-row">
        <StatusBadge status={content.status} />

        <TypeBadge type={content.type} />
      </div>

      <div className="detail-section">
        <span className="detail-label">
          Description
        </span>

        <p className="detail-description">
          {content.description ||
            'No description provided.'}
        </p>
      </div>

      <div className="detail-section">
        <span className="detail-label">
          Created by
        </span>

        <div className="detail-person">
          <div className="mini-avatar">
            {(
              content.createdBy?.firstName?.[0] ||
              'U'
            ).toUpperCase()}
            {(
              content.createdBy?.lastName?.[0] ||
              ''
            ).toUpperCase()}
          </div>

          <div>
            <strong>
              {content.createdBy
                ? `${content.createdBy.firstName} ${content.createdBy.lastName}`
                : 'Unknown'}
            </strong>

            <span>
              {content.createdBy?.email ||
                'Unknown creator'}
            </span>
          </div>
        </div>
      </div>

      <div className="detail-meta-grid">
        <div>
          <span>Created</span>
          <strong>
            {formatDate(content.createdAt)}
          </strong>
        </div>

        <div>
          <span>Updated</span>
          <strong>
            {formatDate(content.updatedAt)}
          </strong>
        </div>

        <div>
          <span>Reviewed</span>
          <strong>
            {content.reviewedAt
              ? formatDate(
                  content.reviewedAt
                )
              : 'Pending'}
          </strong>
        </div>

        <div>
          <span>Approved</span>
          <strong>
            {content.approvedAt
              ? formatDate(
                  content.approvedAt
                )
              : 'Pending'}
          </strong>
        </div>
      </div>

      <div className="detail-section">
        <span className="detail-label">
          Production workflow
        </span>

        <div className="lifecycle">
          <LifecycleStep
            label="Draft"
            active={content.status === 'DRAFT'}
            complete={
              content.status !== 'DRAFT'
            }
          />

          <LifecycleStep
            label="Review"
            active={
              content.status === 'IN_REVIEW' &&
              !content.reviewedById
            }
            complete={
              Boolean(content.reviewedById) ||
              ['APPROVED', 'PUBLISHED'].includes(content.status)
            }
          />

          <LifecycleStep
            label="Approved"
            active={
              content.status === 'APPROVED' &&
              !productionStatus
            }
            complete={
              content.status === 'PUBLISHED' ||
              Boolean(productionStatus)
            }
          />

          <LifecycleStep
            label="Production"
            active={
              Boolean(productionStatus) &&
              productionStatus.job.status !== 'COMPLETED' &&
              content.status !== 'PUBLISHED'
            }
            complete={
              productionStatus?.job?.status === 'COMPLETED' ||
              content.status === 'PUBLISHED'
            }
          />

          <LifecycleStep
            label="Published"
            active={
              content.status === 'PUBLISHED'
            }
            complete={
              content.status === 'PUBLISHED'
            }
          />
        </div>
      </div>

      <div className="detail-section production-handoff-status">
        <span className="detail-label">Production handoff</span>
        {productionStatusLoading ? (
          <p role="status">Loading production status...</p>
        ) : productionStatus ? (
          <>
            <p>
              Programme {formatRuntime(productionStatus.job.programmeDurationSeconds)} + commercials{' '}
              {formatRuntime(productionStatus.job.commercialDurationSeconds)} = final runtime{' '}
              {formatRuntime(productionStatus.job.finalDurationSeconds)}
            </p>
            <p>
              <strong>Submitted to Production</strong>
              {' · '}
              {productionStatus.job.status === 'QUEUED'
                ? 'Queued'
                : ['CLAIMED', 'RENDERING', 'ASSEMBLING', 'UPLOADING'].includes(productionStatus.job.status)
                  ? 'Processing'
                  : productionStatus.job.status === 'COMPLETED'
                    ? 'Completed'
                    : productionStatus.job.status === 'FAILED'
                      ? 'Failed'
                      : productionStatus.job.status}
            </p>
            <p>Project reference: {productionStatus.project.id}</p>
            <p>Production job: {productionStatus.job.id}</p>
            {['CLAIMED', 'RENDERING', 'ASSEMBLING', 'UPLOADING', 'COMPLETED'].includes(productionStatus.job.status) && (
              <>
                <p>
                  Progress: {productionStatus.job.completedSegments} of {productionStatus.job.totalSegments} segments ({productionStatus.progress}%)
                </p>
                <progress max="100" value={productionStatus.progress} aria-label="Production render progress" />
              </>
            )}
            {productionStatus.job.errorMessage && (
              <p className="form-alert form-alert-error" role="alert">
                {productionStatus.job.errorMessage}
              </p>
            )}
            {productionStatus.monitoringStopped && (
              <p role="status">
                Status monitoring paused after 30 minutes. The server still reports {productionStatus.job.status}; it was not marked failed.
              </p>
            )}
          </>
        ) : (
          <>
            {content.status === 'APPROVED' && ['SCRIPT', 'VIDEO'].includes(content.type) && !productionStatus && (
              <label className="production-option">
                <span className="production-option-label">
                  Programme content duration (minutes)
                </span>
                <select
                  value={productionDurationMinutes}
                  onChange={(event) =>
                    onProductionDurationChange(Number(event.target.value))
                  }
                >
                  {Array.from({ length: 45 }, (_, index) => index + 1).map(
                    (duration) => (
                      <option key={duration} value={duration}>
                        {duration} minutes
                      </option>
                    )
                  )}
                </select>
              </label>
            )}
            <p>
              Programme content: {formatRuntime(productionProgrammeSeconds)}; commercials:{' '}
              {productionCommercialAssets.length} selected advertisements totaling{' '}
              {formatRuntime(productionCommercialSeconds)}; estimated final runtime:{' '}
              {formatRuntime(estimatedFinalRuntimeSeconds)}.
            </p>
            {!advertisementSelectionReady && <p role="status">Verifying advertisement selection.</p>}
            {advertisementSelectionReady && !productionCommercialPolicy.valid && (
              <p className="script-upload-error" role="alert">
                {productionCommercialPolicy.message}
              </p>
            )}
            {productionCommercialAssets.map((asset) => (
              <p key={asset.id}>
                {asset.contentTitle} · {asset.originalFilename}: actual duration{' '}
                {formatRuntime(asset.sourceDurationSeconds)}.
              </p>
            ))}
            <p>
              {readyForProduction
                ? 'Ready for Production'
                : content.status === 'DRAFT'
                  ? 'Draft — complete the script, duration and media checks before submission.'
                  : statusLabels[content.status] || content.status}
            </p>
          </>
        )}
      </div>

      <div className="detail-actions">
        {canApproveProduction && readyForProduction && !productionStatus && (
          <button
            className="primary-button full-button"
            disabled={isSendingToProduction || productionStatusLoading}
            onClick={() => onAction(content.id, 'approve-production')}
          >
            {isSendingToProduction ? 'Approving for Production...' : 'Approve for Production'}
          </button>
        )}

        {canSubmit && (
          <button
            className="primary-button full-button"
            onClick={() =>
              onAction(
                content.id,
                'submit-review'
              )
            }
          >
            Submit for Review
          </button>
        )}

        {canReview && (
          <button
            className="secondary-button full-button"
            onClick={() =>
              onAction(
                content.id,
                'review'
              )
            }
          >
            Mark as Reviewed
          </button>
        )}

        {content.status === 'IN_REVIEW' && content.reviewedById && (
          <p>Review completed. Awaiting an authorised approver.</p>
        )}
        {canApprove && (
          <button
            className="primary-button full-button"
            onClick={() =>
              onAction(
                content.id,
                'approve'
              )
            }
          >
            Approve Content
          </button>
        )}

        {canPublish && (
          <button
            className="primary-button full-button"
            onClick={() =>
              onAction(
                content.id,
                'publish'
              )
            }
          >
            Publish Content
          </button>
        )}

        {content.status === 'PUBLISHED' && (
          <div className="published-message">
            This content has been published.
          </div>
        )}
      </div>
    </aside>
  )
}

function LifecycleStep({
  label,
  active,
  complete,
}) {
  return (
    <div
      className={`lifecycle-step ${
        active ? 'active' : ''
      } ${complete ? 'complete' : ''}`}
    >
      <span className="lifecycle-dot">
        {complete ? <>&#10003;</> : null}
      </span>

      <span>{label}</span>
    </div>
  )
}

export default App
