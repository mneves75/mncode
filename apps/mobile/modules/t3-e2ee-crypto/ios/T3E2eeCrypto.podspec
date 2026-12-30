Pod::Spec.new do |s|
  s.name = 'T3E2eeCrypto'
  s.version = '1.0.0'
  s.summary = 'Native CryptoKit and raw deflate primitives for OpenConnect blind E2EE.'
  s.author = 'T3 Tools'
  s.homepage = 'https://t3tools.com'
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
