package com.cryptex.vault.credentials

import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.credentials.provider.PendingIntentHandler
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

internal const val EXTRA_RELAY_HANDLE = "cryptex.internal.relayHandle"

internal fun Intent.hasProviderCredentialRequest(): Boolean =
  PendingIntentHandler.retrieveBeginGetCredentialRequest(this) != null ||
    PendingIntentHandler.retrieveProviderGetCredentialRequest(this) != null ||
    PendingIntentHandler.retrieveProviderCreateCredentialRequest(this) != null

/**
 * Holds the activity that Credential Manager launched so results can be
 * delivered from wherever the request UI completes.
 */
object CredentialRequestBridge {
  @Volatile var resultActivity: CredentialRequestActivity? = null
  @Volatile var requestIntent: Intent? = null
  @Volatile var launchHandle: String? = null
  @Volatile var onRelayCancelled: ((requestId: String) -> Unit)? = null

  fun accepts(intent: Intent): Boolean =
    resultActivity != null && requestIntent != null &&
      launchHandle != null && runCatching {
        intent.getStringExtra(EXTRA_RELAY_HANDLE)
      }.getOrNull() == launchHandle

  fun clear() {
    resultActivity = null
    requestIntent = null
    launchHandle = null
  }
}

/**
 * Relay activity for Credential Manager and autofill requests.
 *
 * Credential Manager launches this activity via the provider PendingIntent and
 * reads the response from its activity result. Results are silently dropped
 * for activities launched with [Intent.FLAG_ACTIVITY_NEW_TASK] or single-task
 * launch modes, so the app's main activity can never deliver them directly.
 * This activity stays in Credential Manager's result chain while the main app
 * handles the request and completes through [CredentialRequestBridge].
 */
class CredentialRequestActivity : Activity() {
  private val answered = AtomicBoolean(false)
  private var appTookOver = false
  private val appResumeWatcher = object : Application.ActivityLifecycleCallbacks {
    override fun onActivityResumed(activity: Activity) {
      if (activity !is CredentialRequestActivity) appTookOver = true
    }
    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivityStopped(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit
  }

  /** Only one answer reaches the caller: the module's result or this relay's own cancel. */
  internal fun claimAnswer() = answered.compareAndSet(false, true)

  override fun onCreate(savedInstanceState: Bundle?) {
    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    super.onCreate(savedInstanceState)
    application.registerActivityLifecycleCallbacks(appResumeWatcher)
    // Config changes don't recreate the relay, so a saved state means process death and nothing
    // can answer the request any more.
    if (savedInstanceState != null) cancelAbandonedRequest() else handleRequest()
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    handleRequest()
  }

  // The relay gets focus for a moment right after each handoff, before Cryptex Vault comes up.
  // It only counts as the user returning once Cryptex Vault has resumed since the handoff.
  // Android 10+ keeps the caller's window resumed in split screen, so focus is the signal there.
  override fun onTopResumedActivityChanged(isTopResumedActivity: Boolean) {
    super.onTopResumedActivityChanged(isTopResumedActivity)
    if (isTopResumedActivity && appTookOver) cancelAbandonedRequest()
  }

  override fun onResume() {
    super.onResume()
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && appTookOver) cancelAbandonedRequest()
  }

  /**
   * The relay is invisible and takes every touch, so a request the user left open (Back, the app
   * icon or Recents from Cryptex Vault) is cancelled rather than left over the caller.
   */
  private fun cancelAbandonedRequest() {
    if (!claimAnswer()) return
    val autofillId = PendingCredentialRequests.requestId(intent)
    autofillId?.let(PendingCredentialRequests::clear)
    if (CredentialRequestBridge.resultActivity === this) {
      CredentialRequestBridge.clear()
      CredentialRequestBridge.onRelayCancelled?.invoke(autofillId ?: providerRequestId(intent))
    }
    setResult(RESULT_CANCELED)
    finish()
  }

  private fun cancel() {
    if (!claimAnswer()) return
    setResult(RESULT_CANCELED)
    finish()
  }

  /**
   * Credential Manager re-launches this activity's PendingIntent while a
   * previous relay task may still be alive; delivery then lands in
   * onNewIntent instead of onCreate and must be re-handoffed to the main
   * app or the request silently dead-ends on a blank relay.
  */
  private fun handleRequest() {
    val autofillRequest = PendingCredentialRequests.resolve(intent)
    val hasProviderRequest = intent.hasProviderCredentialRequest()
    if (autofillRequest != null && !isRequestFresh(autofillRequest)) {
      PendingCredentialRequests.clear(autofillRequest.id)
      intent.replaceExtras(Bundle())
      intent.data = null
      cancel()
      return
    }
    if (autofillRequest == null && !hasProviderRequest) {
      cancel()
      return
    }
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    if (launch == null || !launch.isOwnedByPackage(packageName)) {
      cancel()
      return
    }
    if (autofillRequest != null) {
      launch.action = Intent.ACTION_VIEW
    }
    launch.data = intent.data
    val handle = UUID.randomUUID().toString()
    launch.putExtra(EXTRA_RELAY_HANDLE, handle)
    if (autofillRequest != null) {
      launch.putPendingRequestHandle(
        intent.getStringExtra(EXTRA_PENDING_REQUEST_HANDLE) ?: return cancel(),
      )
      PendingCredentialRequests.markDelivered(autofillRequest.id)
    } else {
      markRequestDelivered()
    }
    launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
    CredentialRequestBridge.resultActivity = this
    CredentialRequestBridge.requestIntent = intent
    CredentialRequestBridge.launchHandle = handle
    appTookOver = false
    val mainTask = getSystemService(ActivityManager::class.java).appTasks.firstOrNull { task ->
      val info = task.taskInfo ?: return@firstOrNull false
      info.baseActivity == launch.component || info.baseIntent.component == launch.component
    }
    startActivity(launch)
    // A repeated handoff can show MainActivity's saved frame while Android
    // leaves its task behind the translucent relay. Bring only Cryptex Vault's main
    // task forward; the caller/relay task stays intact for the final result.
    try {
      mainTask?.moveToFront()
    } catch (_: IllegalArgumentException) {
      // Android can remove a task between appTasks lookup and moveToFront().
    }
  }

  override fun onDestroy() {
    application.unregisterActivityLifecycleCallbacks(appResumeWatcher)
    if (CredentialRequestBridge.resultActivity === this) {
      CredentialRequestBridge.clear()
    }
    super.onDestroy()
  }
}
