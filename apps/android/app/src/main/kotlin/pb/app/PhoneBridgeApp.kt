package pb.app

import android.app.Application

class PhoneBridgeApp : Application() {
    lateinit var pairing: PairingStore
        private set

    override fun onCreate() {
        super.onCreate()
        pairing = PairingStore(this)
    }
}

val android.content.Context.app: PhoneBridgeApp get() = applicationContext as PhoneBridgeApp
