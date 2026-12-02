"""The mapper hub (T1a design in docs/mapper-hub.md) and its library in the runtime (T1d).

plan.py             how many parts a library needs and how large they are (standard library)
library.py          the library: manifest, build keys, checksums, route choice, refusals
registry.py         the only manifest the runtime uses: manifest.json shipped in this package
store.py            the hardened library folder: stored parts, downloads, verified reads
safetensors_file.py the only way a part becomes tensors: safetensors, header checked
buildkey.py         build keys of the loaded models, from their cached files
serve.py            the library's routes on the runtime's MapperRegistry (LATENT_HUB)
pull.py             `python -m latent_hub pull`: the user downloads the parts
hub.py              a direct mapper split into an encoder and a decoder, and two direct
                    mappers chained through a pivot model's cache (torch)

Every module but hub.py needs only the standard library. Running a hub route on loaded
models is T1b's runner; until then a verified route answers 501 and says so.
"""
