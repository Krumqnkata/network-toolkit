package io.github.krumqnkata.networktoolkit.network

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap

/** Plain data read from Android. Field names match the TypeScript schema in src/native/network.ts. */
data class NetworkSnapshot(
    val timestamp: Long,
    val transport: String,
    val isVpn: Boolean,
    val hasInternet: Boolean,
    val isValidated: Boolean,
    val isCaptivePortal: Boolean,
    val isMetered: Boolean,
    val downstreamKbps: Int?,
    val upstreamKbps: Int?,
    val interfaceName: String?,
    val addresses: List<IpAddress>,
    val gateways: List<String>,
    val dnsServers: List<String>,
    val privateDnsActive: Boolean?,
    val privateDnsServer: String?,
    val domains: String?,
    val mtu: Int?,
    val wifi: WifiLink?,
    val cellularOperator: String?,
    /** Strongest radio generation in the current signal report: 5G, 4G, 3G or 2G. */
    val cellularGeneration: String?,
    val cellularDbm: Int?,
    /** Android's 0–4 signal level. */
    val cellularLevel: Int?,
    /** User-visible device name (Settings → About phone), falling back to the model. */
    val deviceName: String?,
    val locationPermission: Boolean,
    val locationEnabled: Boolean,
    /** Airplane mode switch (Settings.Global). */
    val airplaneMode: Boolean?,
    /** The Wi-Fi switch, which can be on while no network is joined. */
    val wifiEnabled: Boolean?,
    /** A wired adapter (USB-C Ethernet), whether or not it is the active network. */
    val ethernet: EthernetState?,
)

data class EthernetState(
    /** An `eth*` interface exists: an adapter is plugged in. */
    val adapter: Boolean,
    /** The interface is up or Android has a wired network: the cable has a link. */
    val linkUp: Boolean,
    /** The wired network got an IPv4 address (DHCP worked). */
    val hasAddress: Boolean,
    /** Android uses the wired network for the internet. */
    val active: Boolean,
    /** Android checked that the wired network reaches the internet. */
    val validated: Boolean,
    val gateway: String?,
)

data class IpAddress(
    val address: String,
    val prefixLength: Int,
    val family: String,
    val scope: String,
)

data class WifiLink(
    val ssid: String?,
    val bssid: String?,
    val hiddenSsid: Boolean,
    val rssi: Int?,
    val frequencyMhz: Int?,
    val linkSpeedMbps: Int?,
    val txLinkSpeedMbps: Int?,
    val rxLinkSpeedMbps: Int?,
    val maxTxLinkSpeedMbps: Int?,
    val wifiStandard: Int?,
    val security: String?,
)

private fun WritableMap.putNullableInt(key: String, value: Int?) {
    if (value == null) putNull(key) else putInt(key, value)
}

private fun WritableMap.putNullableBoolean(key: String, value: Boolean?) {
    if (value == null) putNull(key) else putBoolean(key, value)
}

fun NetworkSnapshot.toWritableMap(): WritableMap =
    Arguments.createMap().apply {
        putDouble("timestamp", timestamp.toDouble())
        putString("transport", transport)
        putBoolean("isVpn", isVpn)
        putBoolean("hasInternet", hasInternet)
        putBoolean("isValidated", isValidated)
        putBoolean("isCaptivePortal", isCaptivePortal)
        putBoolean("isMetered", isMetered)
        putNullableInt("downstreamKbps", downstreamKbps)
        putNullableInt("upstreamKbps", upstreamKbps)
        putString("interfaceName", interfaceName)
        putArray(
            "addresses",
            Arguments.createArray().apply {
                addresses.forEach { address ->
                    pushMap(
                        Arguments.createMap().apply {
                            putString("address", address.address)
                            putInt("prefixLength", address.prefixLength)
                            putString("family", address.family)
                            putString("scope", address.scope)
                        },
                    )
                }
            },
        )
        putArray("gateways", Arguments.createArray().apply { gateways.forEach(::pushString) })
        putArray("dnsServers", Arguments.createArray().apply { dnsServers.forEach(::pushString) })
        putNullableBoolean("privateDnsActive", privateDnsActive)
        putString("privateDnsServer", privateDnsServer)
        putString("domains", domains)
        putNullableInt("mtu", mtu)
        if (wifi == null) {
            putNull("wifi")
        } else {
            putMap(
                "wifi",
                Arguments.createMap().apply {
                    putString("ssid", wifi.ssid)
                    putString("bssid", wifi.bssid)
                    putBoolean("hiddenSsid", wifi.hiddenSsid)
                    putNullableInt("rssi", wifi.rssi)
                    putNullableInt("frequencyMhz", wifi.frequencyMhz)
                    putNullableInt("linkSpeedMbps", wifi.linkSpeedMbps)
                    putNullableInt("txLinkSpeedMbps", wifi.txLinkSpeedMbps)
                    putNullableInt("rxLinkSpeedMbps", wifi.rxLinkSpeedMbps)
                    putNullableInt("maxTxLinkSpeedMbps", wifi.maxTxLinkSpeedMbps)
                    putNullableInt("wifiStandard", wifi.wifiStandard)
                    putString("security", wifi.security)
                },
            )
        }
        putString("cellularOperator", cellularOperator)
        putString("cellularGeneration", cellularGeneration)
        putNullableInt("cellularDbm", cellularDbm)
        putNullableInt("cellularLevel", cellularLevel)
        putString("deviceName", deviceName)
        putBoolean("locationPermission", locationPermission)
        putBoolean("locationEnabled", locationEnabled)
        putNullableBoolean("airplaneMode", airplaneMode)
        putNullableBoolean("wifiEnabled", wifiEnabled)
        val wired = ethernet
        if (wired == null) {
            putNull("ethernet")
        } else {
            putMap(
                "ethernet",
                Arguments.createMap().apply {
                    putBoolean("adapter", wired.adapter)
                    putBoolean("linkUp", wired.linkUp)
                    putBoolean("hasAddress", wired.hasAddress)
                    putBoolean("active", wired.active)
                    putBoolean("validated", wired.validated)
                    putString("gateway", wired.gateway)
                },
            )
        }
    }
