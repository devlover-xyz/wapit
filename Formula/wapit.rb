class Wapit < Formula
  desc "Fake WhatsApp API gateway with a web inbox, for local development"
  homepage "https://devlover-xyz.github.io/wapit/"
  url "https://github.com/devlover-xyz/wapit.git",
      revision: "d199ba1b61117065c714bebbd530e26cc5a61f2a"
  version "0.1.0"
  license "MIT"
  revision 1
  head "https://github.com/devlover-xyz/wapit.git", branch: "main"

  depends_on "node@22"

  def install
    libexec.install "server.js", "package.json", "public"
    (bin/"wapit").write_env_script formula_opt_bin("node@22")/"node", libexec/"server.js",
                                   WAPIT_DATA_DIR: "${WAPIT_DATA_DIR:-#{var}/wapit}"
  end

  service do
    run [opt_bin/"wapit"]
    environment_variables WAPIT_HOST: "127.0.0.1", WAPIT_DATA_DIR: var/"wapit"
    keep_alive true
    log_path var/"log/wapit.log"
    error_log_path var/"log/wapit.log"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/wapit --version")
  end
end
