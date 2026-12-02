package com.lunarain_079.googledriveauth

import android.accounts.Account
import android.app.Activity
import android.content.IntentSender
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.ClearTokenRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.auth.api.identity.RevokeAccessRequest
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.Scope
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class GoogleDriveAuthModule : Module() {
  private var pendingConsent: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("LunarGoogleDriveAuth")

    Function("isAvailable") {
      val context = appContext.reactContext
      context != null && GoogleApiAvailability.getInstance()
        .isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS
    }

    AsyncFunction("authorize") { email: String?, interactive: Boolean, promise: Promise ->
      val context = appContext.reactContext
      if (context == null || (interactive && appContext.currentActivity == null)) {
        promise.reject("DRIVE_UNAVAILABLE", "Google Drive authorization is unavailable.", null)
        return@AsyncFunction
      }
      if (interactive) {
        if (pendingConsent != null) {
          promise.reject("DRIVE_AUTH_BUSY", "Google Drive authorization is already open.", null)
          return@AsyncFunction
        }
        pendingConsent = promise
      }
      val request = AuthorizationRequest.builder().setRequestedScopes(SCOPES)
      if (email != null) request.setAccount(Account(email, "com.google"))
      if (interactive && email == null) request.setPrompt(AuthorizationRequest.Prompt.SELECT_ACCOUNT)

      Identity.getAuthorizationClient(context).authorize(request.build())
        .addOnSuccessListener { result ->
          if (!interactive) {
            if (result.hasResolution()) promise.resolve(null) else resolveToken(promise, result)
          } else if (pendingConsent === promise) {
            val intent = result.pendingIntent
            val activity = appContext.currentActivity
            if (intent == null) {
              pendingConsent = null
              resolveToken(promise, result)
            } else if (activity == null) {
              pendingConsent = null
              promise.reject("DRIVE_UNAVAILABLE", "Google Drive authorization is unavailable.", null)
            } else {
              try {
                activity.startIntentSenderForResult(intent.intentSender, CONSENT_REQUEST, null, 0, 0, 0)
              } catch (_: IntentSender.SendIntentException) {
                pendingConsent = null
                promise.reject("DRIVE_AUTH_FAILED", "Google Drive authorization could not open.", null)
              }
            }
          }
        }
        .addOnFailureListener { error ->
          if (!interactive || pendingConsent === promise) {
            if (interactive) pendingConsent = null
            rejectAuthorization(promise, error)
          }
        }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("clearToken") { token: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("DRIVE_UNAVAILABLE", "Google Drive authorization is unavailable.", null)
        return@AsyncFunction
      }
      Identity.getAuthorizationClient(context).clearToken(ClearTokenRequest.builder().setToken(token).build())
        .addOnSuccessListener { promise.resolve(null) }
        .addOnFailureListener { error -> rejectAuthorization(promise, error) }
    }

    AsyncFunction("revoke") { email: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("DRIVE_UNAVAILABLE", "Google Drive authorization is unavailable.", null)
        return@AsyncFunction
      }
      val request = RevokeAccessRequest.builder()
        .setAccount(Account(email, "com.google"))
        .setScopes(SCOPES)
        .build()
      Identity.getAuthorizationClient(context).revokeAccess(request)
        .addOnSuccessListener { promise.resolve(null) }
        .addOnFailureListener { error -> rejectAuthorization(promise, error) }
    }

    OnActivityResult { activity, result ->
      if (result.requestCode == CONSENT_REQUEST) {
        val promise = pendingConsent
        pendingConsent = null
        if (promise != null) {
          if (result.resultCode != Activity.RESULT_OK) {
            promise.resolve(null)
          } else {
            try {
              resolveToken(promise, Identity.getAuthorizationClient(activity).getAuthorizationResultFromIntent(result.data))
            } catch (error: ApiException) {
              rejectAuthorization(promise, error)
            }
          }
        }
      }
    }
  }

  private fun resolveToken(promise: Promise, result: AuthorizationResult) {
    val token = result.accessToken
    if (token == null || DRIVE_SCOPE !in result.grantedScopes) {
      promise.reject("DRIVE_AUTH_FAILED", "Google Drive permission was not granted.", null)
    } else {
      promise.resolve(token)
    }
  }

  private fun rejectAuthorization(promise: Promise, error: Exception) {
    val status = (error as? ApiException)?.statusCode
    val message = if (status != null) "Google Drive authorization failed (status $status)." else "Google Drive authorization failed."
    promise.reject("DRIVE_AUTH_FAILED", message, null)
  }

  companion object {
    private const val DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.appdata"
    private const val CONSENT_REQUEST = 24067
    private val SCOPES = listOf(Scope(DRIVE_SCOPE))
  }
}
