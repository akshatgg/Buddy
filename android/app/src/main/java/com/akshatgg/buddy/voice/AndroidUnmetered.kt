package com.akshatgg.buddy.voice

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities

/**
 * Whether the phone is on a network that costs nothing per byte (Wi-Fi, or any network Android does not count as metered),
 * from the network Android is using now. The phone may have no network, or a metered one, and then this says no.
 */
class AndroidUnmetered(context: Context) : Unmetered {
    private val connectivity = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager

    override fun now(): Boolean = runCatching {
        val caps = connectivity.getNetworkCapabilities(connectivity.activeNetwork) ?: return false
        caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
    }.getOrDefault(false)

    override fun watch(listener: () -> Unit): () -> Unit {
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { listener() }
            override fun onLost(network: Network) { listener() }
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) { listener() }
        }
        val registered = runCatching { connectivity.registerDefaultNetworkCallback(callback) }.isSuccess
        return { if (registered) runCatching { connectivity.unregisterNetworkCallback(callback) } }
    }
}
