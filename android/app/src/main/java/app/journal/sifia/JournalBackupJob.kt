package app.journal.sifia

import android.app.KeyguardManager
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import java.util.UUID

private const val jobId = 0x4A424B
private const val keyField = "keyId"
private val main = Handler(Looper.getMainLooper())

class JournalBackupScheduler(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "JournalBackupScheduler"

  @ReactMethod
  fun schedule(key: String, promise: Promise) {
    main.post {
      try {
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (scheduler.getPendingJob(jobId)?.extras?.getString(keyField) == key) {
          promise.resolve(true)
        } else {
          val extras = PersistableBundle().apply { putString(keyField, key) }
          val job = JobInfo.Builder(jobId, ComponentName(context, JournalBackupJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPeriodic(60 * 60 * 1000L)
            .setPersisted(true)
            .setExtras(extras)
            .build()
          promise.resolve(scheduler.schedule(job) == JobScheduler.RESULT_SUCCESS)
        }
      } catch (error: Exception) {
        promise.reject("BACKUP_SCHEDULE_UNAVAILABLE", error)
      }
    }
  }

  @ReactMethod
  fun cancel(key: String) {
    main.post {
      val scheduler = context.getSystemService(JobScheduler::class.java)
      if (scheduler.getPendingJob(jobId)?.extras?.getString(keyField) == key) scheduler.cancel(jobId)
    }
  }

  @ReactMethod
  fun isRunning(run: String, promise: Promise) {
    main.post { promise.resolve(JournalBackupJob.active?.runId == run) }
  }

  @ReactMethod
  fun finish(run: String, success: Boolean) {
    main.post { JournalBackupJob.active?.complete(run, success) }
  }
}

class JournalBackupJob : JobService() {
  companion object { internal var active: JournalBackupJob? = null }
  internal var runId: String? = null
    private set
  private var params: JobParameters? = null
  private var listener: ReactInstanceEventListener? = null
  private val host get() = (application as MainApplication).reactHost
  private val timeout = Runnable { runId?.let { complete(it, false) } }

  override fun onStartJob(parameters: JobParameters): Boolean {
    val key = parameters.extras.getString(keyField) ?: return false
    if (getSystemService(KeyguardManager::class.java).isDeviceLocked) return false
    val run = UUID.randomUUID().toString()
    params = parameters
    runId = run
    active = this
    main.postDelayed(timeout, 90000L)

    fun start(context: ReactContext) {
      if (runId != run) return
      val data = Arguments.createMap().apply { putString("run", run); putString(keyField, key) }
      HeadlessJsTaskContext.getInstance(context).startTask(HeadlessJsTaskConfig("JournalBackupTask", data, 90000L, true))
    }

    val ready = host.currentReactContext
    if (ready != null) start(ready) else {
      val onReady = object : ReactInstanceEventListener {
        override fun onReactContextInitialized(context: ReactContext) {
          host.removeReactInstanceEventListener(this)
          listener = null
          start(context)
        }
      }
      listener = onReady
      host.addReactInstanceEventListener(onReady)
      host.start()
    }
    return true
  }

  internal fun complete(run: String, success: Boolean) {
    if (run != runId) return
    val current = params ?: return
    clearRun()
    jobFinished(current, !success)
  }

  override fun onStopJob(parameters: JobParameters): Boolean {
    clearRun()
    return false // Periodic work remains eligible at the next OS opportunity.
  }

  private fun clearRun() {
    val run = runId ?: return
    runId = null
    active = null
    params = null
    listener?.let { host.removeReactInstanceEventListener(it) }
    listener = null
    main.removeCallbacks(timeout)
    host.currentReactContext?.emitDeviceEvent("journalBackgroundBackupStopped", run)
  }
}
