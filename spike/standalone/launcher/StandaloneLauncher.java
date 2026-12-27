import java.io.IOException;

/**
 * Optional front for the bundled backend: makes standard input a lifeline to the client.
 *
 * The client starts the backend with a pipe on standard input and never writes to it. When the
 * client exits -- cleanly, by crashing or by being killed -- the operating system closes the
 * client's end, the read below returns end-of-file, and the backend stops itself instead of
 * living on as an orphan. Closing the pipe on purpose is also a graceful stop: System.exit runs
 * the shutdown hooks, which a kill does not.
 *
 * Lives outside the server so the server stays unchanged: compiled into its own directory, put
 * first on the class path, and named as the main class in place of er.server.MainKt.
 *
 *   javac --release 21 -cp <bundle>/server/lib/server-<version>.jar -d <bundle>/server/launcher \
 *       StandaloneLauncher.java
 */
public final class StandaloneLauncher {
    public static void main(String[] args) {
        Thread lifeline = new Thread(() -> {
            try {
                while (System.in.read() != -1) {
                    // The client sends nothing; anything that does arrive is ignored.
                }
            } catch (IOException e) {
                // A broken pipe means the same as end-of-file here.
            }
            System.err.println("standalone: the client is gone, stopping");
            System.exit(0);
        }, "client-lifeline");
        lifeline.setDaemon(true);
        lifeline.start();
        er.server.MainKt.main(args);
    }
}
