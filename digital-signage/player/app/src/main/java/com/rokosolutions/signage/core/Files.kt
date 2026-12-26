package com.rokosolutions.signage.core

import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/** Writes a whole file or nothing, even if the power goes in the middle. */
fun File.writeSafely(text: String) {
    parentFile?.mkdirs()
    val temp = File("$path.tmp")
    FileOutputStream(temp).use {
        it.write(text.toByteArray())
        it.fd.sync()
    }
    if (!temp.renameTo(this)) throw IOException("Could not save $name")
}
