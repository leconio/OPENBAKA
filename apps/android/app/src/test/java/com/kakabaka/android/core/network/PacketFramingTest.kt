package com.kakabaka.android.core.network

import org.junit.Assert.*
import org.junit.Test
import java.io.*

class PacketFramingTest {
    @Test fun packetBoundariesSurviveAStream() {
        val first = ByteArray(1500) { (it % 255).toByte() }
        val second = ByteArray(40) { 42 }
        val bytes = ByteArrayOutputStream()
        val output = DataOutputStream(bytes)
        PacketFraming.write(output, first)
        PacketFraming.write(output, second)
        val input = DataInputStream(ByteArrayInputStream(bytes.toByteArray()))
        assertArrayEquals(first, PacketFraming.read(input))
        assertArrayEquals(second, PacketFraming.read(input))
    }
    @Test fun rejectsOversizedNegativeAndTruncatedFrames() {
        for (size in listOf(-1, 0, 19, 65536)) {
            val bytes = ByteArrayOutputStream()
            DataOutputStream(bytes).writeInt(size)
            assertThrows(IOException::class.java) { PacketFraming.read(DataInputStream(ByteArrayInputStream(bytes.toByteArray()))) }
        }
        val bytes = ByteArrayOutputStream()
        DataOutputStream(bytes).writeInt(40)
        assertThrows(EOFException::class.java) { PacketFraming.read(DataInputStream(ByteArrayInputStream(bytes.toByteArray()))) }
    }
}
