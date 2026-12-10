package app.siutracker.android

import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.internal.http.HttpMethod
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.TimeUnit

internal data class NativeHttpResponse(
    val status: Int,
    val headers: Map<String, String>,
    val body: String,
)

/**
 * Native WebDAV-capable HTTP client (bypasses WebView CORS restrictions).
 * Credentials and payloads are never logged.
 */
internal object WebDavHttpClient {
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    fun execute(
        method: String,
        url: String,
        headers: Map<String, String>,
        body: String?,
    ): NativeHttpResponse {
        val upper = method.trim().uppercase(Locale.US)
        require(upper.matches(Regex("^[A-Z]+$"))) { "Invalid HTTP method" }

        var contentTypeValue: String? = null
        val builder = Request.Builder().url(url)
        for ((key, value) in headers) {
            if (key.equals("Content-Type", ignoreCase = true)) {
                contentTypeValue = value
            }
            builder.header(key, value)
        }

        val mediaType = contentTypeValue?.toMediaTypeOrNull()
        val requestBody: RequestBody? = when {
            !HttpMethod.permitsRequestBody(upper) -> null
            body != null -> body.toByteArray(StandardCharsets.UTF_8).toRequestBody(mediaType)
            HttpMethod.requiresRequestBody(upper) -> ByteArray(0).toRequestBody(mediaType)
            else -> null
        }

        val request = builder.method(upper, requestBody).build()
        client.newCall(request).execute().use { response ->
            val outHeaders = LinkedHashMap<String, String>()
            val names = response.headers.names()
            for (name in names) {
                val joined = response.headers.values(name).joinToString(", ")
                outHeaders[name.lowercase(Locale.US)] = joined
            }
            val text = response.body.string()
            return NativeHttpResponse(
                status = response.code,
                headers = outHeaders,
                body = text,
            )
        }
    }
}
