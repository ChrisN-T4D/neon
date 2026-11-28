package app.neon.phone.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SignInTest {
    private val neon = "https://neon.example.com"

    @Test fun normalizeKeepsOnlyAnHttpsOrigin() {
        assertEquals("https://auth.example.com", SignIn.normalize("auth.example.com"))
        assertEquals("https://auth.example.com", SignIn.normalize(" https://Auth.Example.com/login?rd=x "))
        assertEquals("https://auth.example.com", SignIn.normalize("https://auth.example.com:443/"))
        assertEquals("https://auth.example.com:8443", SignIn.normalize("https://auth.example.com:8443"))
        assertNull(SignIn.normalize("http://auth.example.com"))
        assertNull(SignIn.normalize("https://user:pw@auth.example.com"))
        assertNull(SignIn.normalize(""))
        assertNull(SignIn.normalize(null))
        assertNull(SignIn.normalize("not a url at all"))
    }

    @Test fun aRedirectToAnotherHttpsHostIsTheSignInServer() {
        assertEquals("https://auth.example.com", SignIn.fromRedirect(neon, "https://auth.example.com/api/oidc/authorization?client_id=neon"))
        assertEquals("https://login.other.org", SignIn.fromRedirect(neon, "https://login.other.org/?rd=https%3A%2F%2Fneon.example.com%2F"))
    }

    @Test fun aRedirectThatStaysOnNeonOrIsNotHttpsIsNot() {
        assertNull(SignIn.fromRedirect(neon, "/auth/login?next=%2F"))
        assertNull(SignIn.fromRedirect(neon, "https://neon.example.com/auth/login"))
        assertNull(SignIn.fromRedirect(neon, "http://auth.example.com/"))
        assertNull(SignIn.fromRedirect(neon, null))
        assertNull(SignIn.fromRedirect(neon, ""))
    }

    @Test fun onlyNeonTheConfirmedServerAndABuildSuffixStayInTheApp() {
        assertTrue(SignIn.inApp("neon.example.com", "neon.example.com", null, ""))
        assertTrue(SignIn.inApp("auth.example.com", "neon.example.com", "auth.example.com", ""))
        assertTrue(SignIn.inApp("auth.lab.test", "neon.lab.test", null, "lab.test"))
        assertFalse(SignIn.inApp("auth.example.com", "neon.example.com", null, ""))
        assertFalse(SignIn.inApp("auth.someone-else.com", "neon.example.com", "auth.example.com", ""))
        assertFalse(SignIn.inApp(null, "neon.example.com", "auth.example.com", ""))
        assertFalse(SignIn.inApp("", "neon.example.com", null, ""))
    }
}
