package pb.app

import android.app.Application

class PhoneBridgeApp : Application() {
    lateinit var pairing: PairingStore
        private set
    val setup by lazy { pb.app.setup.SetupController(this) }

    override fun onCreate() {
        super.onCreate()
        pairing = PairingStore(this)
    }
}

val android.content.Context.app: PhoneBridgeApp get() = applicationContext as PhoneBridgeApp
