import forge from 'node-forge';

export const TST_INFO_OID = '1.2.840.113549.1.9.16.1.4';

const keys = forge.pki.rsa.generateKeyPair(1024);
const tsaCert = forge.pki.createCertificate();
tsaCert.publicKey = keys.publicKey;
tsaCert.serialNumber = '02';
tsaCert.validity.notBefore = new Date(Date.now() - 86400000);
tsaCert.validity.notAfter = new Date(Date.now() + 86400000 * 365);
tsaCert.setSubject([{ name: 'commonName', value: 'Test TSA' }]);
tsaCert.setIssuer([{ name: 'commonName', value: 'Test TSA' }]);
tsaCert.sign(keys.privateKey, forge.md.sha256.create());

const { asn1 } = forge;
const node = (type: number, value: string | forge.asn1.Asn1[]) =>
  asn1.create(asn1.Class.UNIVERSAL, type, Array.isArray(value), value);
const oid = (id: string) => node(asn1.Type.OID, asn1.oidToDer(id).getBytes());

function tstInfoDer(imprint: string, imprintOid: string): string {
  return asn1
    .toDer(
      node(asn1.Type.SEQUENCE, [
        node(asn1.Type.INTEGER, asn1.integerToDer(1).getBytes()),
        oid('1.2.3.4.1'),
        node(asn1.Type.SEQUENCE, [
          node(asn1.Type.SEQUENCE, [oid(imprintOid), node(asn1.Type.NULL, '')]),
          node(asn1.Type.OCTETSTRING, imprint),
        ]),
        node(asn1.Type.INTEGER, asn1.integerToDer(42).getBytes()),
        node(asn1.Type.GENERALIZEDTIME, '20260102030405Z'),
      ])
    )
    .getBytes();
}

/** An RFC 3161 token whose TSTInfo carries the given document hash. */
export function timestampToken(
  imprint: string,
  imprintOid: string = forge.pki.oids.sha256
): forge.asn1.Asn1 {
  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(tstInfoDer(imprint, imprintOid));
  p7.addCertificate(tsaCert);
  p7.addSigner({
    key: keys.privateKey,
    certificate: tsaCert,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: TST_INFO_OID },
      { type: forge.pki.oids.messageDigest },
    ],
  });
  p7.sign();
  const contentInfo = p7.toAsn1();
  // node-forge always labels the content as id-data; a TSA labels it TSTInfo
  const signedData = (contentInfo.value as forge.asn1.Asn1[])[1]
    .value as forge.asn1.Asn1[];
  const encap = (signedData[0].value as forge.asn1.Asn1[])[2]
    .value as forge.asn1.Asn1[];
  encap[0] = oid(TST_INFO_OID);
  return contentInfo;
}

/** The whole answer a TSA gives: status "granted", then the token. */
export function timestampReply(imprint: string): Uint8Array<ArrayBuffer> {
  const reply = node(asn1.Type.SEQUENCE, [
    node(asn1.Type.SEQUENCE, [node(asn1.Type.INTEGER, '\x00')]),
    timestampToken(imprint),
  ]);
  return Uint8Array.from(asn1.toDer(reply).getBytes(), (c) => c.charCodeAt(0));
}
