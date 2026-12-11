import { useCallback, useEffect, useState } from 'react'

const emptyConsent = {
  signerName: '',
  signerIdentityRef: '',
  termsVersion: '',
  signedAt: '',
  expiresAt: '',
  evidenceMediaAssetId: '',
  permittedUseDescription: '',
  compensationTerms: '',
  territory: '',
  allowedPlatforms: '',
  permitsImageUse: false,
  permitsRecordedVoice: false,
  permitsAiVoiceCloning: false,
  permitsCommercialUse: false,
  signatureVerified: false,
}

function localError(error, fallback) {
  return error?.message || fallback
}

export default function ActorsWorkspace({
  apiRequest,
  userPermissions = [],
  canManageSelectedOrganization = false,
}) {
  const canRead = userPermissions.includes('actors.read')
  const canCreate = userPermissions.includes('actors.create')
  const canManage = userPermissions.includes('actors.manage')
  const canManageConsent = userPermissions.includes('actors.consent.manage')
  const canManageDelegations = canManage && canManageSelectedOrganization

  const [actors, setActors] = useState([])
  const [selectedActorId, setSelectedActorId] = useState('')
  const [consents, setConsents] = useState([])
  const [delegations, setDelegations] = useState([])
  const [evidenceAssets, setEvidenceAssets] = useState([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [newActor, setNewActor] = useState({ displayName: '', description: '' })
  const [editActor, setEditActor] = useState({
    displayName: '',
    description: '',
    responsibleManagerId: '',
    isActive: true,
  })
  const [consentForm, setConsentForm] = useState(emptyConsent)
  const [delegationForm, setDelegationForm] = useState({
    signerUserId: '',
    reason: '',
    expiresAt: '',
  })

  const selectedActor = actors.find(actor => actor.id === selectedActorId) || null

  const loadActors = useCallback(async (preferredId = '') => {
    setLoading(true)
    setError('')
    try {
      const payload = await apiRequest('/api/actors?includeInactive=true')
      const nextActors = Array.isArray(payload?.actors) ? payload.actors : []
      setActors(nextActors)
      const nextId = preferredId || selectedActorId
      const nextSelected = nextActors.find(actor => actor.id === nextId) || nextActors[0] || null
      setSelectedActorId(nextSelected?.id || '')
      if (nextSelected) {
        setEditActor({
          displayName: nextSelected.displayName || '',
          description: nextSelected.description || '',
          responsibleManagerId: nextSelected.responsibleManagerId || '',
          isActive: nextSelected.isActive !== false,
        })
      }
    } catch (requestError) {
      setError(localError(requestError, 'Unable to load Actors.'))
    } finally {
      setLoading(false)
    }
  }, [apiRequest, selectedActorId])

  const loadActorDetails = useCallback(async actorId => {
    if (!actorId) {
      setConsents([])
      setDelegations([])
      return
    }

    setError('')
    try {
      const consentPayload = await apiRequest(
        `/api/actor-consents?actorId=${encodeURIComponent(actorId)}`
      )
      setConsents(Array.isArray(consentPayload?.consents) ? consentPayload.consents : [])

      if (canManageDelegations) {
        const delegationPayload = await apiRequest(
          `/api/actors/${encodeURIComponent(actorId)}/signing-delegations?includeInactive=true`
        )
        setDelegations(
          Array.isArray(delegationPayload?.delegations)
            ? delegationPayload.delegations
            : []
        )
      } else {
        setDelegations([])
      }
    } catch (requestError) {
      setError(localError(requestError, 'Unable to load Actor records.'))
    }
  }, [apiRequest, canManageDelegations])

  useEffect(() => {
    if (canRead) loadActors()
  }, [canRead, loadActors])

  useEffect(() => {
    if (selectedActor) {
      setEditActor({
        displayName: selectedActor.displayName || '',
        description: selectedActor.description || '',
        responsibleManagerId: selectedActor.responsibleManagerId || '',
        isActive: selectedActor.isActive !== false,
      })
      loadActorDetails(selectedActor.id)
    }
  }, [selectedActorId])

  useEffect(() => {
    if (canManageConsent) {
      apiRequest('/api/assets/?limit=100&offset=0')
        .then(payload => {
          const assets = Array.isArray(payload?.assets) ? payload.assets : []
          setEvidenceAssets(assets.filter(asset => asset.status === 'AVAILABLE'))
        })
        .catch(requestError => {
          setError(localError(requestError, 'Unable to load evidence files.'))
        })
    }
  }, [apiRequest, canManageConsent])

  async function submitNewActor(event) {
    event.preventDefault()
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const payload = await apiRequest('/api/actors', {
        method: 'POST',
        body: newActor,
      })
      setNewActor({ displayName: '', description: '' })
      setNotice('Actor created.')
      await loadActors(payload?.actor?.id || '')
    } catch (requestError) {
      setError(localError(requestError, 'Unable to create Actor.'))
    } finally {
      setSaving(false)
    }
  }

  async function saveActor(event) {
    event.preventDefault()
    if (!selectedActor) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await apiRequest(`/api/actors/${encodeURIComponent(selectedActor.id)}`, {
        method: 'PATCH',
        body: {
          ...editActor,
          responsibleManagerId: editActor.responsibleManagerId.trim() || null,
        },
      })
      setNotice('Actor details updated.')
      await loadActors(selectedActor.id)
    } catch (requestError) {
      setError(localError(requestError, 'Unable to update Actor.'))
    } finally {
      setSaving(false)
    }
  }

  async function submitConsent(event) {
    event.preventDefault()
    if (!selectedActor) return
    if (!consentForm.signatureVerified) {
      setError('Confirm verified signature evidence before recording consent.')
      return
    }
    if (!consentForm.evidenceMediaAssetId) {
      setError('Select an available evidence file from the Media Library.')
      return
    }

    setSaving(true)
    setError('')
    setNotice('')
    try {
      await apiRequest('/api/actor-consents', {
        method: 'POST',
        body: {
          actorId: selectedActor.id,
          signerName: consentForm.signerName.trim(),
          signerIdentityRef: consentForm.signerIdentityRef.trim(),
          termsVersion: consentForm.termsVersion.trim(),
          signedAt: new Date(consentForm.signedAt).toISOString(),
          expiresAt: consentForm.expiresAt
            ? new Date(consentForm.expiresAt).toISOString()
            : null,
          evidenceMediaAssetId: consentForm.evidenceMediaAssetId,
          permittedUseDescription: consentForm.permittedUseDescription,
          compensationTerms: consentForm.compensationTerms,
          territory: consentForm.territory,
          allowedPlatforms: consentForm.allowedPlatforms
            .split(',')
            .map(value => value.trim())
            .filter(Boolean),
          permitsImageUse: consentForm.permitsImageUse,
          permitsRecordedVoice: consentForm.permitsRecordedVoice,
          permitsAiVoiceCloning: consentForm.permitsAiVoiceCloning,
          permitsCommercialUse: consentForm.permitsCommercialUse,
          signatureVerified: true,
        },
      })
      setConsentForm(emptyConsent)
      setNotice('Consent recorded.')
      await loadActorDetails(selectedActor.id)
    } catch (requestError) {
      setError(localError(requestError, 'Unable to record consent.'))
    } finally {
      setSaving(false)
    }
  }

  async function revokeConsent(consentId) {
    if (!window.confirm('Revoke this Actor consent record?')) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await apiRequest(`/api/actor-consents/${encodeURIComponent(consentId)}/revoke`, {
        method: 'POST',
        body: {},
      })
      setNotice('Consent revoked.')
      await loadActorDetails(selectedActorId)
    } catch (requestError) {
      setError(localError(requestError, 'Unable to revoke consent.'))
    } finally {
      setSaving(false)
    }
  }

  async function createDelegation(event) {
    event.preventDefault()
    if (!selectedActor) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await apiRequest(
        `/api/actors/${encodeURIComponent(selectedActor.id)}/signing-delegations`,
        {
          method: 'POST',
          body: {
            signerUserId: delegationForm.signerUserId.trim(),
            reason: delegationForm.reason.trim(),
            expiresAt: delegationForm.expiresAt
              ? new Date(delegationForm.expiresAt).toISOString()
              : null,
          },
        }
      )
      setDelegationForm({ signerUserId: '', reason: '', expiresAt: '' })
      setNotice('Signing delegation granted.')
      await loadActorDetails(selectedActor.id)
    } catch (requestError) {
      setError(localError(requestError, 'Unable to grant signing delegation.'))
    } finally {
      setSaving(false)
    }
  }

  async function revokeDelegation(delegationId) {
    const reason = window.prompt('Reason for revoking this delegation:')
    if (!reason?.trim()) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await apiRequest(
        `/api/actors/${encodeURIComponent(selectedActorId)}/signing-delegations/${encodeURIComponent(delegationId)}/revoke`,
        { method: 'POST', body: { reason: reason.trim() } }
      )
      setNotice('Signing delegation revoked.')
      await loadActorDetails(selectedActorId)
    } catch (requestError) {
      setError(localError(requestError, 'Unable to revoke signing delegation.'))
    } finally {
      setSaving(false)
    }
  }

  if (!canRead) {
    return <section className="workspace-panel"><p>You do not have permission to view Actors in this organisation.</p></section>
  }

  return (
    <div className="actors-workspace">
      <section className="workspace-panel">
        <div className="workspace-panel-heading">
          <h2>Actors</h2>
          <p>Manage talent records, responsible Managers, usage consent and Actor-specific signing authority.</p>
        </div>

        {error && <p className="actors-message actors-error" role="alert">{error}</p>}
        {notice && <p className="actors-message actors-success" role="status">{notice}</p>}

        <div className="actors-list">
          {loading && <p>Loading Actors…</p>}
          {!loading && actors.length === 0 && <p>No Actor records are available in this organisation and workspace.</p>}
          {actors.map(actor => (
            <button
              type="button"
              key={actor.id}
              className={`actors-list-item ${selectedActorId === actor.id ? 'selected' : ''}`}
              onClick={() => setSelectedActorId(actor.id)}
            >
              <span>
                <strong>{actor.displayName}</strong>
                <small>{actor.isActive ? 'Active' : 'Inactive'}</small>
              </span>
              <span aria-hidden="true">›</span>
            </button>
          ))}
        </div>
      </section>

      {canCreate && (
        <section className="workspace-panel">
          <div className="workspace-panel-heading">
            <h2>Create Actor</h2>
            <p>Add an Actor profile to the selected organisation and workspace.</p>
          </div>
          <form onSubmit={submitNewActor} className="actors-form">
            <label className="workspace-field">
              <span>Display name</span>
              <input
                required
                maxLength={160}
                value={newActor.displayName}
                onChange={event => setNewActor(current => ({ ...current, displayName: event.target.value }))}
              />
            </label>
            <label className="workspace-field">
              <span>Description</span>
              <textarea
                maxLength={2000}
                value={newActor.description}
                onChange={event => setNewActor(current => ({ ...current, description: event.target.value }))}
              />
            </label>
            <button className="primary-button" type="submit" disabled={saving}>Create Actor</button>
          </form>
        </section>
      )}

      {selectedActor && (
        <>
          {canManage && (
            <section className="workspace-panel">
              <div className="workspace-panel-heading">
                <h2>Actor profile</h2>
                <p>Changes are validated by the organisation-scoped Actor service.</p>
              </div>
              <form onSubmit={saveActor} className="actors-form">
                <label className="workspace-field">
                  <span>Display name</span>
                  <input required maxLength={160} value={editActor.displayName}
                    onChange={event => setEditActor(current => ({ ...current, displayName: event.target.value }))} />
                </label>
                <label className="workspace-field">
                  <span>Description</span>
                  <textarea maxLength={2000} value={editActor.description}
                    onChange={event => setEditActor(current => ({ ...current, description: event.target.value }))} />
                </label>
                <label className="workspace-field">
                  <span>Responsible Manager user ID</span>
                  <input value={editActor.responsibleManagerId}
                    placeholder="Enter an active organisation Manager user ID"
                    onChange={event => setEditActor(current => ({ ...current, responsibleManagerId: event.target.value }))} />
                </label>
                <label className="actors-checkbox">
                  <input type="checkbox" checked={editActor.isActive}
                    onChange={event => setEditActor(current => ({ ...current, isActive: event.target.checked }))} />
                  Actor is active
                </label>
                <button className="primary-button" type="submit" disabled={saving}>Save Actor</button>
              </form>
            </section>
          )}

          <section className="workspace-panel">
            <div className="workspace-panel-heading">
              <h2>Usage consent</h2>
              <p>Consent records require an available evidence file and independently verified signer identity and signature.</p>
            </div>

            {consents.length === 0 && <p>No consent records found for this Actor.</p>}
            <div className="actors-record-list">
              {consents.map(consent => (
                <article className="actors-record" key={consent.id}>
                  <div>
                    <strong>{consent.signerName || 'Consent record'}</strong>
                    <small>{consent.status || 'Status unavailable'} · {consent.termsVersion || 'No terms version'}</small>
                    <small>Signed: {consent.signedAt ? new Date(consent.signedAt).toLocaleString() : 'Not recorded'}</small>
                  </div>
                  {canManageConsent && consent.status === 'ACTIVE' && (
                    <button type="button" className="secondary-button" disabled={saving}
                      onClick={() => revokeConsent(consent.id)}>Revoke</button>
                  )}
                </article>
              ))}
            </div>

            {canManageConsent && (
              <form onSubmit={submitConsent} className="actors-form actors-form-spaced">
                <h3>Record verified consent</h3>
                <label className="workspace-field">
                  <span>Signer name</span>
                  <input required value={consentForm.signerName}
                    onChange={event => setConsentForm(current => ({ ...current, signerName: event.target.value }))} />
                </label>
                <label className="workspace-field">
                  <span>Signer identity reference</span>
                  <input required value={consentForm.signerIdentityRef}
                    onChange={event => setConsentForm(current => ({ ...current, signerIdentityRef: event.target.value }))} />
                </label>
                <label className="workspace-field">
                  <span>Terms version</span>
                  <input required value={consentForm.termsVersion}
                    onChange={event => setConsentForm(current => ({ ...current, termsVersion: event.target.value }))} />
                </label>
                <label className="workspace-field">
                  <span>Signed date and time</span>
                  <input required type="datetime-local" value={consentForm.signedAt}
                    onChange={event => setConsentForm(current => ({ ...current, signedAt: event.target.value }))} />
                </label>
                <label className="workspace-field">
                  <span>Expiry (optional)</span>
                  <input type="datetime-local" value={consentForm.expiresAt}
                    onChange={event => setConsentForm(current => ({ ...current, expiresAt: event.target.value }))} />
                </label>
                <label className="workspace-field">
                  <span>Available evidence file</span>
                  <select required value={consentForm.evidenceMediaAssetId}
                    onChange={event => setConsentForm(current => ({ ...current, evidenceMediaAssetId: event.target.value }))}>
                    <option value="">Select an available Media Library asset</option>
                    {evidenceAssets.map(asset => (
                      <option key={asset.id} value={asset.id}>{asset.originalFilename || asset.filename || asset.id}</option>
                    ))}
                  </select>
                </label>
                <label className="workspace-field">
                  <span>Permitted use description</span>
                  <textarea value={consentForm.permittedUseDescription}
                    onChange={event => setConsentForm(current => ({ ...current, permittedUseDescription: event.target.value }))} />
                </label>
                <label className="workspace-field">
                  <span>Compensation terms</span>
                  <textarea value={consentForm.compensationTerms}
                    onChange={event => setConsentForm(current => ({ ...current, compensationTerms: event.target.value }))} />
                </label>
                <label className="workspace-field">
                  <span>Territory</span>
                  <input value={consentForm.territory}
                    onChange={event => setConsentForm(current => ({ ...current, territory: event.target.value }))} />
                </label>
                <label className="workspace-field">
                  <span>Allowed platforms (comma separated)</span>
                  <input value={consentForm.allowedPlatforms}
                    onChange={event => setConsentForm(current => ({ ...current, allowedPlatforms: event.target.value }))} />
                </label>
                <div className="actors-checkbox-grid">
                  {[
                    ['permitsImageUse', 'Image use'],
                    ['permitsRecordedVoice', 'Recorded voice use'],
                    ['permitsAiVoiceCloning', 'AI voice cloning'],
                    ['permitsCommercialUse', 'Commercial use'],
                  ].map(([key, label]) => (
                    <label className="actors-checkbox" key={key}>
                      <input type="checkbox" checked={consentForm[key]}
                        onChange={event => setConsentForm(current => ({ ...current, [key]: event.target.checked }))} />
                      {label}
                    </label>
                  ))}
                </div>
                <label className="actors-checkbox actors-verification">
                  <input type="checkbox" required checked={consentForm.signatureVerified}
                    onChange={event => setConsentForm(current => ({ ...current, signatureVerified: event.target.checked }))} />
                  I have independently verified the signer identity and signature evidence. Uploading a file alone does not establish verification.
                </label>
                <button className="primary-button" type="submit" disabled={saving || evidenceAssets.length === 0}>Record consent</button>
                {evidenceAssets.length === 0 && <small>No AVAILABLE evidence files were returned by the Media Library.</small>}
              </form>
            )}
          </section>

          {canManageDelegations && (
            <section className="workspace-panel">
              <div className="workspace-panel-heading">
                <h2>Signing delegations</h2>
                <p>Organisation Admins can grant or revoke Actor-specific signing authority. The API validates Manager assignment and organisation membership.</p>
              </div>
              <div className="actors-record-list">
                {delegations.length === 0 && <p>No signing delegations found.</p>}
                {delegations.map(delegation => (
                  <article className="actors-record" key={delegation.id}>
                    <div>
                      <strong>{delegation.signerUserId}</strong>
                      <small>{delegation.status || (delegation.revokedAt ? 'REVOKED' : 'ACTIVE')}</small>
                      <small>{delegation.reason || ''}</small>
                    </div>
                    {!delegation.revokedAt && (
                      <button type="button" className="secondary-button" disabled={saving}
                        onClick={() => revokeDelegation(delegation.id)}>Revoke</button>
                    )}
                  </article>
                ))}
              </div>
              <form onSubmit={createDelegation} className="actors-form actors-form-spaced">
                <h3>Grant signing delegation</h3>
                <label className="workspace-field">
                  <span>Signer user ID</span>
                  <input required value={delegationForm.signerUserId}
                    onChange={event => setDelegationForm(current => ({ ...current, signerUserId: event.target.value }))} />
                </label>
                <label className="workspace-field">
                  <span>Reason</span>
                  <textarea required value={delegationForm.reason}
                    onChange={event => setDelegationForm(current => ({ ...current, reason: event.target.value }))} />
                </label>
                <label className="workspace-field">
                  <span>Expiry (optional)</span>
                  <input type="datetime-local" value={delegationForm.expiresAt}
                    onChange={event => setDelegationForm(current => ({ ...current, expiresAt: event.target.value }))} />
                </label>
                <button className="primary-button" type="submit" disabled={saving}>Grant delegation</button>
              </form>
            </section>
          )}
        </>
      )}
    </div>
  )
}
