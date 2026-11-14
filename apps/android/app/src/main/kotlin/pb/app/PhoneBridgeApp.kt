package pb.app

import android.app.Application

class PhoneBridgeApp : Application() {
    lateinit var pairing: PairingStore
        private set
    /** Created on first use, after [pairing]. */
    val controller by lazy { pb.app.setup.PhoneController(this) }

    override fun onCreate() {
        super.onCreate()
        pairing = PairingStore(this)
    }
}

val android.content.Context.app: PhoneBridgeApp get() = applicationContext as PhoneBridgeApp
