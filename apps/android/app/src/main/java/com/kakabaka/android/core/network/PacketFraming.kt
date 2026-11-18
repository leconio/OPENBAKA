package com.kakabaka.android.core.network

import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException

object PacketFraming {
    const val MAX_PACKET = 65535
    fun read(input: DataInputStream): ByteArray {
        val size = input.readInt()
        if (size !in 20..MAX_PACKET) throw IOException("Invalid packet length")
        return ByteArray(size).also { input.readFully(it) }
    }
    fun write(output: DataOutputStream, packet: ByteArray, size: Int = packet.size) {
        if (size !in 20..MAX_PACKET || size > packet.size) throw IOException("Invalid packet length")
        output.writeInt(size)
        output.write(packet, 0, size)
        output.flush()
    }
}
