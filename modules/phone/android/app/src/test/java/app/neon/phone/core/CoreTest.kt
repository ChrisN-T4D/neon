package app.neon.phone.core

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64

class CoreTest {
    @Test fun parsesGatewayMessages() {
        assertEquals(Incoming.Challenge("abc="), Wire.parse("""{"v":1,"type":"challenge","nonce":"abc="}"""))
        assertEquals(Incoming.Ping(5), Wire.parse("""{"v":1,"type":"ping","t":5}"""))
        assertEquals(Incoming.Ready(9), Wire.parse("""{"v":1,"type":"ready","t":9}"""))
        assertEquals(Incoming.Bye("x"), Wire.parse("""{"v":1,"type":"bye","reason":"x"}"""))
        val c = Wire.parse("""{"v":1,"type":"call","id":"i1","tool":"phone.ring","args":{"seconds":3},"tier":"auto","deadline_ms":15000,"agent":"claude","summary":"Ring"}""") as Incoming.Call
        assertEquals("phone.ring", c.tool); assertEquals(3, c.args.getInt("seconds")); assertEquals("auto", c.tier)
    }

    @Test fun badOrUnknownFramesAreIgnoredNotFatal() {
        assertTrue(Wire.parse("not json") is Incoming.Unknown)
        assertTrue(Wire.parse("""{"type":"zzz"}""") is Incoming.Unknown)
        assertTrue(Wire.parse("""{"type":"call","tool":"x"}""") is Incoming.Unknown) // no id
        assertTrue(Wire.parse("""{"type":"challenge"}""") is Incoming.Unknown)       // no nonce
    }

    @Test fun resultsFollowTheSchema() {
        val ok = JSONObject(Wire.resultOk("i", JSONObject().put("posted", true)))
        assertTrue(ok.getBoolean("ok")); assertFalse(ok.has("error")); assertEquals(1, ok.getInt("v"))
        val err = JSONObject(Wire.resultError("i", "unsupported", "nope"))
        assertFalse(err.getBoolean("ok")); assertFalse(err.has("data")); assertEquals("unsupported", err.getJSONObject("error").getString("code"))
    }

    @Test fun helloSignatureCoversNonceAndDeviceId() {
        val kp = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        val nonce = Base64.getEncoder().encodeToString(ByteArray(32) { it.toByte() })
        val hello = JSONObject(Handshake.hello(nonce, "dev-1", "0.2.0", listOf("a")) { data ->
            Signature.getInstance("SHA256withECDSA").run { initSign(kp.private); update(data); sign() }
        })
        assertEquals("hello", hello.getString("type")); assertEquals("dev-1", hello.getString("device_id"))
        val sig = Base64.getDecoder().decode(hello.getString("sig"))
        fun verifies(payload: ByteArray) = Signature.getInstance("SHA256withECDSA").run { initVerify(kp.public); update(payload); verify(sig) }
        assertTrue(verifies(Handshake.signedPayload(nonce, "dev-1")))
        assertFalse(verifies(Handshake.signedPayload(nonce, "dev-2")))
    }

    @Test fun pemHasHeadersAndWrapsAt64() {
        val pem = Handshake.publicKeyPem(ByteArray(120) { 1 })
        assertTrue(pem.startsWith("-----BEGIN PUBLIC KEY-----\n")); assertTrue(pem.endsWith("-----END PUBLIC KEY-----\n"))
        assertTrue(pem.lines().all { it.length <= 64 })
    }

    @Test fun plaintextOnlyToPrivateHosts() {
        assertEquals("http://100.64.0.10:11410", NetPolicy.normalizeBase("100.64.0.10:11410/"))
        assertEquals("http://localhost:1", NetPolicy.normalizeBase("http://localhost:1"))
        assertEquals("http://192.168.1.20:8", NetPolicy.normalizeBase("192.168.1.20:8"))
        assertEquals("http://server.tail1234.ts.net:11410", NetPolicy.normalizeBase("server.tail1234.ts.net:11410"))
        assertNull(NetPolicy.normalizeBase("http://8.8.8.8:80"))
        assertNull(NetPolicy.normalizeBase("http://100.128.0.1:80"))   // just outside 100.64/10
        assertNull(NetPolicy.normalizeBase("http://example.com"))
        assertEquals("https://example.com", NetPolicy.normalizeBase("https://example.com/"))
        assertNull(NetPolicy.normalizeBase("ftp://100.1.1.1"))
    }

    @Test fun urls() {
        assertEquals("ws://100.1.1.1:11410/device", NetPolicy.deviceUrl("http://100.1.1.1:11410"))
        assertEquals("wss://h/device", NetPolicy.deviceUrl("https://h"))
        assertEquals("http://h:1/pair", NetPolicy.pairUrl("http://h:1"))
    }

    @Test fun backoffGrowsAndIsCapped() {
        assertEquals(1000L, Backoff.delayMs(0, 0.5))
        assertEquals(2000L, Backoff.delayMs(1, 0.5))
        assertEquals(60_000L, Backoff.delayMs(20, 1.0))
        assertTrue(Backoff.delayMs(3, 0.0) < Backoff.delayMs(3, 1.0))
    }
}

class AskWireTest {
    @org.junit.Test fun asksAreWellFormedAndAnswersParse() {
        val a = org.json.JSONObject(Wire.ask("q1", "remind me to stretch"))
        org.junit.Assert.assertEquals("ask", a.getString("type")); org.junit.Assert.assertEquals("q1", a.getString("id")); org.junit.Assert.assertEquals(1, a.getInt("v"))
        val first = Wire.parse("""{"v":1,"type":"answer","id":"q1","text":"","route":"neon","done":false}""") as Incoming.Answer
        org.junit.Assert.assertEquals(Incoming.Answer("q1", "", "neon", false, null), first)
        val last = Wire.parse("""{"v":1,"type":"answer","id":"q1","text":"Done.","done":true}""") as Incoming.Answer
        org.junit.Assert.assertTrue(last.done); org.junit.Assert.assertNull(last.route)
        val err = Wire.parse("""{"v":1,"type":"answer","id":"q1","done":true,"error":"busy"}""") as Incoming.Answer
        org.junit.Assert.assertEquals("busy", err.error)
        org.junit.Assert.assertTrue(Wire.parse("""{"type":"answer","text":"x"}""") is Incoming.Unknown) // no id
    }
}

class VoiceWireTest {
    @org.junit.Test fun audioFramesAndVoiceRepliesRoundTrip() {
        val pcm = byteArrayOf(1, 0, 2, 0, -1, 127)
        val a = org.json.JSONObject(Wire.audio("t1", 3, 16000, pcm, true))
        org.junit.Assert.assertEquals("audio", a.getString("type")); org.junit.Assert.assertEquals(3, a.getInt("seq")); org.junit.Assert.assertEquals(16000, a.getInt("rate"))
        org.junit.Assert.assertTrue(a.getBoolean("last")); org.junit.Assert.assertArrayEquals(pcm, java.util.Base64.getDecoder().decode(a.getString("data")))
        org.junit.Assert.assertTrue(org.json.JSONObject(Wire.ask("q", "hi", true)).getBoolean("speak")); org.junit.Assert.assertFalse(org.json.JSONObject(Wire.ask("q", "hi")).has("speak"))
        val t = Wire.parse("""{"v":1,"type":"transcript","id":"t1","text":"remind me"}""") as Incoming.Transcript
        org.junit.Assert.assertEquals(Incoming.Transcript("t1", "remind me", null), t)
        val e = Wire.parse("""{"v":1,"type":"transcript","id":"t1","error":"busy"}""") as Incoming.Transcript
        org.junit.Assert.assertEquals("busy", e.error)
        val sp = Wire.parse("""{"v":1,"type":"speech","id":"t1","seq":0,"rate":24000,"data":"${java.util.Base64.getEncoder().encodeToString(pcm)}","done":false}""") as Incoming.Speech
        org.junit.Assert.assertArrayEquals(pcm, sp.pcm); org.junit.Assert.assertEquals(24000, sp.rate); org.junit.Assert.assertFalse(sp.done)
        val fail = Wire.parse("""{"v":1,"type":"speech","id":"t1","done":true,"error":"voice unavailable"}""") as Incoming.Speech
        org.junit.Assert.assertTrue(fail.done); org.junit.Assert.assertEquals("voice unavailable", fail.error); org.junit.Assert.assertEquals(0, fail.pcm.size)
        org.junit.Assert.assertTrue(Wire.parse("""{"type":"speech","data":"AA=="}""") is Incoming.Unknown)
        val eos = Wire.parse("""{"v":1,"type":"end_of_speech","id":"t1"}""") as Incoming.EndOfSpeech
        org.junit.Assert.assertEquals(Incoming.EndOfSpeech("t1"), eos)
        org.junit.Assert.assertTrue(Wire.parse("""{"v":1,"type":"end_of_speech"}""") is Incoming.Unknown)
    }
}
