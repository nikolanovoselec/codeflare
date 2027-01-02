#!/usr/bin/env node
// Applies Codeflare's reviewed compatibility patch to the exact locked pi-goal
// release. The package remains upstream-owned and integrity-locked; this version-aware
// image-build transform adds the session-local PR-review control
// channel, compact Goal prompts/status, and a bounded continuation dispatch interval
// without a companion extension or permanent fork. Every transformed source is calculated before
// any package file is written so version or source-layout drift fails closed.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const EXPECTED_PI_GOAL_VERSION = '0.54.3';
export const SUPPORTED_PI_GOAL_VERSIONS = Object.freeze([
  EXPECTED_PI_GOAL_VERSION,
  '0.54.4',
  '0.54.8',
  '0.54.11',
  '0.54.13',
  '0.54.15',
  '0.55.0',
  '0.55.1',
  '0.55.5',
  '0.55.11',
  '0.55.12',
  '0.55.13',
  '0.56.0',
  '0.58.3',
  '0.58.4',
]);
// 0.54.15 npm SHA-512 verified; all src bytes also matched authenticated
// narumiruna/pi-extensions@980db40db9b1db3b8dc92b2b1837eb06841bfea2.
// The only runtime delta from 0.54.13 is completionStatusTimer.unref?.().
// Accept only pristine or our exact prepared bytes, including on repeat runs.
const REVIEWED_05415 = {
  'src/accounting.ts': ['31b3a5a4ddd86fd2e8370af64e5592dfa01fad88316fd7a6217790049d586bcf'],
  'src/command-registration.ts': ['4b643682b31e99d333ceba1c117ca7ee8e08a1d3733463658f26fb7a9bbff6d8'],
  'src/command.ts': ['756dc522b6e35bb7b35786cbb904329a02077edde2f4dc945ae36c5b9f6914e3'],
  'src/commands.ts': ['55a838c0894bba0586088c8e781c533c99e43eb401713fbefda8da29f49e098d', 'b8d91f678b3cc5e9002266f3aa7b68bae7ade5e156d428aca33be681944d63c0', '3b002d46c752ba7c0e5f126aa67a0101d60d94cfdc9a023283db777b8c7a8daa'],
  'src/errors.ts': ['afcc4d60414da733f09d0fce7acd00c8d7b961088d7ff701cd96b31eefcc608c'],
  'src/goal-contract.ts': ['8add9c3b4715b09c79962e1aefe0279a9a83fabf3e4a998cef2fff2bc2f29d15'],
  'src/goal.ts': ['edfc9affd3b7b9492f31fea833a67590a97b51a94a68cf39e95908424cf4db3e', '12c9c560d54c1d455ecb69547454b356d2f3386acbe5c63920668e7f6bc8fbd0'],
  'src/index.ts': ['6ab0c01a44bf7bb78010c9d55713edbacb5a1bfbaa10d558835f906d589b6082'],
  'src/lifecycle.ts': ['e758af48b13dd7688bbc6adb9a2881f6cc0d7c34b702eb37b894d22d79b10a23', '9c820876c4ef5dc29a0b0eedb99bbbd0e8adf844548e2846eab05f2f46edb0b2', '1b382e17997fd6787a840c458485c9154762b5cad6353e8a14564af6f14726e0', '2394e7a07b77e87a4f8b69e2344a211cb70b9db6800e46f5850ed9aae090ecbb', 'eb23482044fd703e3309cc1cdfaa080339dfc8cba1935ab48d753ac63bbf58a3', 'a6d86d3c9210b047a3aa058771b4c1fb45031ae31919cb80f9f873e301ce34cf'],
  'src/markers.ts': ['cfd25799640ac51230c7f11740cb7d8dd955d7ef7c461e0d3ca9286a7968d837'],
  'src/menu.ts': ['5a64f4eb6c1bc1d2cc02956df30b3f5eeaf9cedafaf7265704c1c958758fede4'],
  'src/persistence.ts': ['fc4a213f97c9396fcdfa9123266c4095d092e64bdc96f5e45322e471614bd47c', '569a15d883edc43f65caf4e2cc4c2aad35c849f0929366d6c693c0ed0d203306', '4fa8d1bc25bd671476d8eca90b1172258729169d5d7dbcedb76a5771c86590d3'],
  'src/prompts.ts': ['9aec92ac4d8319dd1086a072271c75be8f638a0692fd8a03d10fda4b9337c88c', '8595c4a6aee3b485504f6c0d0ab51091d669fc6bfd9ff89ba94c251934ef2231', 'f32fec7ff2b06897024610b420064f007191732c7f7559a79212ced6063f1f93', 'c0c33c9dfd8aa073dc8556c3ded2ad776042e339a3cc20218fb89c03fa803fdb'],
  'src/run-protocol.ts': ['05a387d77f28502eca06213460fdb375614d784741a306b7e66a7fff9bd3bba3'],
  'src/runtime.ts': ['4dbb2be140a035241265724ebb91401a08417f4d8abed2e58973bf8baa72f706', '3c44ff728961ab627b334a32ce847cfdfefa6125763e9839680df63d2eee1ea0', '4019c9459448c51f3c0efdf4ba8544b4a7b9ebbb74651ff37c9b3204126621b6', '882f238d3fcab62fc66585cd2d6c280bbc82b4ad07fc0b0a432e2f1d1fa18a13', '8b4d5d333ad9fd6d72ff5af197373df355e9ead3e6e4a6b5bf4ed189084dfd35', 'bead8799b2875ddac71c071b26b557aad8d359ec5e028db1f9e3e16b363a983a', '3d991b39fd44e11e15912e8bd1eb186d675b2108f3050bd1643d4f3c76711868'],
  'src/safety.ts': ['e12c9fb224286697b4424c976a5c159c2a2bdca70feb34e756b208f92182b8e8', 'd08d3a99ac0b4e4e0c87c5c81eb30ea5df832632078a6ab6283aeb01a3a6ff5d', 'bbc3cf5eb62de385a45ba305234714ecaa6dc45388c4a5850c15f4afcc54934a', '9080f7f0d651318c57007b30da982355bd4bc838757bcb80b5731a373aed1a44'],
  'src/settings-ui.ts': ['a0482ed1fb6bf15a00a251ea576419248e9ae81fbae485145ae78a62798127d5'],
  'src/settings.ts': ['0a16915b084ffc1ec69e3884fe29e8ab2edb3675e5d87f8ccff67e386c3bd4b9', 'e2fafa65a07b40a8c7fbd46fcf95c3177ecd16afaa961443dbdd69d312689ba4', 'b849014f307cafca8195ecbaafd95c2c075226542b9c86a4a025214aa06210e3', 'e579b7dce3886a111e91e5731a3b4f63de0386bfbe7981198c7803246ff362bf'],
  'src/tool-policy.ts': ['c0aec081211be439d6dd8ee752240989697e6178673540d7212d1708ba15c627', '863ad95d1d4b5891fbc7b9756be89a4f366027b44e7c46b7c6929f72ef3f5ee0', '6b64f8dea9b2d03119371b3e27352837f97239fa028938447cfb4198e3ec2665'],
  'src/tools.ts': ['97a365b184c80d78444719fd90ab1ccec69ba54675b0d679feccdd36ade99feb', '0b3a6d03446208caddf4ac659693a1eac91b0546459f6ce4c516252e5b240641', '1983a25e794fb09112d259f0f99669e3d4ae5854c4e90bf0c253dfd80bc1647a', '6857e69cef66cf560ef550908820cec4e87dc146cbbe1d9e8387d478f53197e9', '45df48850bde811165d8399b0689228979544c41d061b87f961b4f92937370d6'],
  'src/wait.ts': ['5ab36f8be3270aa9cb34c36cb77c0b696453e4e378f756b159b5274d45711347'],
  'src/workflow-mutex.ts': ['46b8103f49e48092d95d00b5e0877041537c7ee41453689def457c4addbc15d3'],
};
// Registry-integrity-verified 0.55.0; retain native transactional settings,
// recovery status and usage-limit scope. Only pristine and these prepared
// source bytes are accepted, including the two new quota-recovery modules.
// 0.55.1 registry SHA-512 verified; every src byte matches 0.55.0 and
// narumiruna/pi-extensions@935080628841bb143faca9d5d9f436887a3d15c0.
// Only the Kit dependency floor changes to ^0.70.0; reuse exact source identities.
const REVIEWED_0550 = {
  'src/accounting.ts': ['31b3a5a4ddd86fd2e8370af64e5592dfa01fad88316fd7a6217790049d586bcf'],
  'src/command-registration.ts': ['4b643682b31e99d333ceba1c117ca7ee8e08a1d3733463658f26fb7a9bbff6d8'],
  'src/command.ts': ['756dc522b6e35bb7b35786cbb904329a02077edde2f4dc945ae36c5b9f6914e3'],
  'src/commands.ts': ['55a838c0894bba0586088c8e781c533c99e43eb401713fbefda8da29f49e098d', 'b8d91f678b3cc5e9002266f3aa7b68bae7ade5e156d428aca33be681944d63c0', '3b002d46c752ba7c0e5f126aa67a0101d60d94cfdc9a023283db777b8c7a8daa'],
  'src/errors.ts': ['d63ba6baa68f7e96ff8ad3b72632a488beebd537a3623a87e372aced2b459c66'],
  'src/goal-contract.ts': ['8add9c3b4715b09c79962e1aefe0279a9a83fabf3e4a998cef2fff2bc2f29d15'],
  'src/goal.ts': ['edfc9affd3b7b9492f31fea833a67590a97b51a94a68cf39e95908424cf4db3e', '12c9c560d54c1d455ecb69547454b356d2f3386acbe5c63920668e7f6bc8fbd0'],
  'src/index.ts': ['6ab0c01a44bf7bb78010c9d55713edbacb5a1bfbaa10d558835f906d589b6082'],
  'src/lifecycle.ts': ['08ed365de82a77c273713849d8bef29b1618d09fb60c04f81b954dd49dce860e', '1740c0005e1fed749ed41dc89656021812701682d4b658b155628005fc5d4898', 'b6c28b62e4392d84878af4507fc06f9611b6b0c402b7b6f12b49b4c58704d536', '8983470c4579e3eb37b92dd46ff3c4ab9e4e979fd60f7a4a94a56e1ac2dae0bb', '67548a689ea051c80f42436c4b3a84a9273bce873adde337dbcb2282ab75bead', 'dceebdcf943b208c83d533bb428b0545cc435b7119c6c361f68415823cd46ebc', 'bb4340b0fc2fb8aa7ffc8472b3ce73e2629fc528caac0b2fc82fc50e60c28caf'],
  'src/markers.ts': ['cfd25799640ac51230c7f11740cb7d8dd955d7ef7c461e0d3ca9286a7968d837'],
  'src/menu.ts': ['5a64f4eb6c1bc1d2cc02956df30b3f5eeaf9cedafaf7265704c1c958758fede4'],
  'src/persistence.ts': ['a8133d3e0c045bc1f1e7e92e0f1a39d29354a0544929bbf087e6bd87599289eb', '7534d0c683a977707c11e47ab6c65fada16026160f50eb5507f4a82c7bf8de89', '23dce41d29b14c749761a7be9102eadbf406b17b2143d066aeddf3d62cceb94f'],
  'src/prompts.ts': ['9aec92ac4d8319dd1086a072271c75be8f638a0692fd8a03d10fda4b9337c88c', 'f32fec7ff2b06897024610b420064f007191732c7f7559a79212ced6063f1f93', 'c0c33c9dfd8aa073dc8556c3ded2ad776042e339a3cc20218fb89c03fa803fdb'],
  'src/run-protocol.ts': ['05a387d77f28502eca06213460fdb375614d784741a306b7e66a7fff9bd3bba3'],
  'src/runtime.ts': ['4209576f004cf53acfd2921e61e3c2bdfc1239de02213e9389162b7ac570e108', '6882478248ffd12849a1fbf6ccf2e91a0ec06426c86a3d1c19198898afcc8296', '4cd6904f27681c89b3a3daaf423b3011a4e7eaff3baf0df8952ef1b6746e3b01', '300b60e53fe9b5e03464a63dd95aca2b434ddd9239d98149eec947acac05506f', '4f1ff5b26b246756748dd7d0a001148a7b55faeb16f03b834b46a98916fb1f86', '7f457328e2e83940a9968d643579545d9b6f294c42df6180fb70fd0691f73dfc', '6c5a48d949abd0554ecf37f15165b044d77a11babe333372b6cc45c17975c138', '273dbaff0709b5fe98c918a51981208f3a5db22e28810e857806c9e7586ae2d1', '7743b727e007f3bfc7ad05bc55789062661058c5fe7536dceba4c5265ce5d26a', '9049df29f41adbd8dffbcd13bb4071d27e30cea7ddbd9803856b27563e597730'],
  'src/safety.ts': ['e12c9fb224286697b4424c976a5c159c2a2bdca70feb34e756b208f92182b8e8', 'd08d3a99ac0b4e4e0c87c5c81eb30ea5df832632078a6ab6283aeb01a3a6ff5d', 'bbc3cf5eb62de385a45ba305234714ecaa6dc45388c4a5850c15f4afcc54934a', '9080f7f0d651318c57007b30da982355bd4bc838757bcb80b5731a373aed1a44'],
  'src/settings-ui.ts': ['f53f1bdd172677f94086e2337f70156fb32b96fdf5575bc990cb514aff6b46ca'],
  'src/settings.ts': ['13f44680f34aa5faf06e7fbb172afbed815d705dc225f57930435a4cb5a54dcd', 'fde069d225410345e89e6ec20ec0bf3a01294a76034f09a395d4823d8f8d8293', '581a46716081b85f0f43a3d2662fdfc0e258a9a77cab68104968b5bd5f5427cc'],
  'src/tool-policy.ts': ['c0aec081211be439d6dd8ee752240989697e6178673540d7212d1708ba15c627', '6b64f8dea9b2d03119371b3e27352837f97239fa028938447cfb4198e3ec2665'],
  'src/tools.ts': ['97a365b184c80d78444719fd90ab1ccec69ba54675b0d679feccdd36ade99feb', '0b3a6d03446208caddf4ac659693a1eac91b0546459f6ce4c516252e5b240641', '1983a25e794fb09112d259f0f99669e3d4ae5854c4e90bf0c253dfd80bc1647a', '6857e69cef66cf560ef550908820cec4e87dc146cbbe1d9e8387d478f53197e9', '45df48850bde811165d8399b0689228979544c41d061b87f961b4f92937370d6'],
  'src/usage-limit-recovery.ts': ['a95b9a5855691c155cb645e940386f6842eb5e74e33fd8b4577f03835f0fc88d'],
  'src/usage-reset.ts': ['378fbb2a5ddf5f3c478661b68de93b245a6457b61faf72ce3506ac2664334788'],
  'src/wait.ts': ['49590fa18cfdc14dd456349fc36acdc6fb9020d054ae3dd12f58fc54f1e31406'],
  'src/workflow-mutex.ts': ['46b8103f49e48092d95d00b5e0877041537c7ee41453689def457c4addbc15d3'],
};
// Registry SHA-512 verified 0.55.5; retain exact pristine and prepared
// source identities, including the new wait renderer.
const REVIEWED_0555 = {
  'src/accounting.ts': ['810f867c97e95b2379ac75023781c29417ba3796cbe637a18a27894b53f486b6'],
  'src/command-registration.ts': ['4b643682b31e99d333ceba1c117ca7ee8e08a1d3733463658f26fb7a9bbff6d8'],
  'src/command.ts': ['505bc1b7c277fe02457c76b833f9fd631e0ba921adbdcdbb27409cb92095661c'],
  'src/commands.ts': ['55a838c0894bba0586088c8e781c533c99e43eb401713fbefda8da29f49e098d', 'b8d91f678b3cc5e9002266f3aa7b68bae7ade5e156d428aca33be681944d63c0', '3b002d46c752ba7c0e5f126aa67a0101d60d94cfdc9a023283db777b8c7a8daa'],
  'src/errors.ts': ['d63ba6baa68f7e96ff8ad3b72632a488beebd537a3623a87e372aced2b459c66'],
  'src/goal-contract.ts': ['8add9c3b4715b09c79962e1aefe0279a9a83fabf3e4a998cef2fff2bc2f29d15'],
  'src/goal.ts': ['edfc9affd3b7b9492f31fea833a67590a97b51a94a68cf39e95908424cf4db3e', '12c9c560d54c1d455ecb69547454b356d2f3386acbe5c63920668e7f6bc8fbd0'],
  'src/index.ts': ['6ab0c01a44bf7bb78010c9d55713edbacb5a1bfbaa10d558835f906d589b6082'],
  'src/lifecycle.ts': ['08ed365de82a77c273713849d8bef29b1618d09fb60c04f81b954dd49dce860e', '1740c0005e1fed749ed41dc89656021812701682d4b658b155628005fc5d4898', 'b6c28b62e4392d84878af4507fc06f9611b6b0c402b7b6f12b49b4c58704d536', '8983470c4579e3eb37b92dd46ff3c4ab9e4e979fd60f7a4a94a56e1ac2dae0bb', '67548a689ea051c80f42436c4b3a84a9273bce873adde337dbcb2282ab75bead', 'dceebdcf943b208c83d533bb428b0545cc435b7119c6c361f68415823cd46ebc', 'bb4340b0fc2fb8aa7ffc8472b3ce73e2629fc528caac0b2fc82fc50e60c28caf', '711e86e2bf6ea8e014bd580ec584ed675e7bbc2da707af5b87d3064b88da73d1', '00c9e0b09b671f89f32cd24cf6b60c6438a3800de5284533add531dc03619f47'],
  'src/markers.ts': ['cfd25799640ac51230c7f11740cb7d8dd955d7ef7c461e0d3ca9286a7968d837'],
  'src/menu.ts': ['5a64f4eb6c1bc1d2cc02956df30b3f5eeaf9cedafaf7265704c1c958758fede4'],
  'src/persistence.ts': ['a8133d3e0c045bc1f1e7e92e0f1a39d29354a0544929bbf087e6bd87599289eb', '7534d0c683a977707c11e47ab6c65fada16026160f50eb5507f4a82c7bf8de89', '23dce41d29b14c749761a7be9102eadbf406b17b2143d066aeddf3d62cceb94f'],
  'src/prompts.ts': ['9aec92ac4d8319dd1086a072271c75be8f638a0692fd8a03d10fda4b9337c88c', 'f32fec7ff2b06897024610b420064f007191732c7f7559a79212ced6063f1f93', 'c0c33c9dfd8aa073dc8556c3ded2ad776042e339a3cc20218fb89c03fa803fdb'],
  'src/run-protocol.ts': ['05a387d77f28502eca06213460fdb375614d784741a306b7e66a7fff9bd3bba3'],
  'src/runtime.ts': ['e4c63080a85a7059f906ce6342fe2b90eb2826d9afff0accb64b8d080f914fee', '6882478248ffd12849a1fbf6ccf2e91a0ec06426c86a3d1c19198898afcc8296', '4cd6904f27681c89b3a3daaf423b3011a4e7eaff3baf0df8952ef1b6746e3b01', '300b60e53fe9b5e03464a63dd95aca2b434ddd9239d98149eec947acac05506f', '4f1ff5b26b246756748dd7d0a001148a7b55faeb16f03b834b46a98916fb1f86', '7f457328e2e83940a9968d643579545d9b6f294c42df6180fb70fd0691f73dfc', '6c5a48d949abd0554ecf37f15165b044d77a11babe333372b6cc45c17975c138', '273dbaff0709b5fe98c918a51981208f3a5db22e28810e857806c9e7586ae2d1', '7743b727e007f3bfc7ad05bc55789062661058c5fe7536dceba4c5265ce5d26a', '9049df29f41adbd8dffbcd13bb4071d27e30cea7ddbd9803856b27563e597730', '91072c8cd2fb33466a2e474e13e9e5d15330c5315d02f05ea347aeb56b9a7328', '08c98df6afb49327cc7067ce661079dcd360d2d17adeec6d565fdaae576f7f6a'],
  'src/safety.ts': ['e12c9fb224286697b4424c976a5c159c2a2bdca70feb34e756b208f92182b8e8', 'bbc3cf5eb62de385a45ba305234714ecaa6dc45388c4a5850c15f4afcc54934a', '9080f7f0d651318c57007b30da982355bd4bc838757bcb80b5731a373aed1a44'],
  'src/settings-ui.ts': ['f53f1bdd172677f94086e2337f70156fb32b96fdf5575bc990cb514aff6b46ca'],
  'src/settings.ts': ['13f44680f34aa5faf06e7fbb172afbed815d705dc225f57930435a4cb5a54dcd', 'fde069d225410345e89e6ec20ec0bf3a01294a76034f09a395d4823d8f8d8293', '581a46716081b85f0f43a3d2662fdfc0e258a9a77cab68104968b5bd5f5427cc'],
  'src/tool-policy.ts': ['c0aec081211be439d6dd8ee752240989697e6178673540d7212d1708ba15c627', '6b64f8dea9b2d03119371b3e27352837f97239fa028938447cfb4198e3ec2665'],
  'src/tools.ts': ['422711ae483882b7b16c36879a971c3cf1c89806ee8cb0eca54b4ee881c8b3d9', 'ea3f263afbd945b68e2e00b80dedeb2a4eb3eaedc3fac06933ae89d45049cad2', '97755ab8b01a9eece10f9241e6440d2a9810f785ebd77d3e9729a01c2909fdb5', '1cf83a6ca7fc6c45a2c6e6b6d53d2d6a0167d874c09f4bffb4a5ce41a3af50b7', '6518a3f891ca2ffe145744d744590582065c79a24658521a863142a2141fca20', '01e7a167af3f178ac07e498df83e694e94e6bac7c774e026c8cb1ba2908c4d5d'],
  'src/usage-limit-recovery.ts': ['a95b9a5855691c155cb645e940386f6842eb5e74e33fd8b4577f03835f0fc88d'],
  'src/usage-reset.ts': ['378fbb2a5ddf5f3c478661b68de93b245a6457b61faf72ce3506ac2664334788'],
  'src/wait-renderer.ts': ['8b44a833ce2aa00b7d41ab1efad0ec6a56e711c9c7615efc0e5f11cbf5fe6ff7'],
  'src/wait.ts': ['49590fa18cfdc14dd456349fc36acdc6fb9020d054ae3dd12f58fc54f1e31406'],
  'src/workflow-mutex.ts': ['46b8103f49e48092d95d00b5e0877041537c7ee41453689def457c4addbc15d3'],
};
// The verified 0.55.11 sources retain the 0.55.5 profile except for the
// checkpoint reader. It reads compact checkpoints but leaves full writes intact.
const REVIEWED_05511 = {
  ...REVIEWED_0555,
  'src/persistence.ts': ['f943c4f9b702c145a11adbfaedf16f37c6b0a588a7a436b0eaffbf63036741a5', 'f8989e1e28c2755d88bbc76de8603ae4b4e9f403ea8d66e0c410f07acdf21feb'],
};
// Registry SHA-512 verified. 0.55.12 changes the legacy checkpoint lookup;
// 0.55.13 adds a configurable default wait deadline to the native settings.
const REVIEWED_05512 = {
  ...REVIEWED_05511,
  'src/persistence.ts': ['fb3289c2216b70e7cde4b080aa63dece49edf7349999b79747de23bf18d42888', '1b13f92b3bdd50ffbdb708334e20d8e3b4195674228d46a1943debdaf5c1b557'],
};
const REVIEWED_05513 = {
  ...REVIEWED_05512,
  'src/prompts.ts': ['43f75de31aab73730f1db0833f826927b4c9a90fb4f3da65a1327cd3c02034ab', REVIEWED_05512['src/prompts.ts'].at(-1)],
  'src/settings.ts': ['29bcee4092816d94fdff35b33c7e9c98597b25dee78073229a86ba721c2d71b0', 'e87ee7a42fca90f0a872ce487d3a4d2d13412b0877d31d7b7185fb058082b9ce'],
  'src/settings-ui.ts': ['05784eed423d5ef0b3c5f648d7751eaf74de6e3281873f4978e9f13ce23a743c'],
  'src/tools.ts': ['aaff10b88d05b786c212ec0692fa1834792eaceafa454533676c2169536df151', '65e8ff49f1969e6b36638fc7f711cd713277641e5c356b33706805d6aaf49032', '762a060eb7f81f7e57753e628c9519a9b696b4d933266a7a2c51b5322d5a3903', '8035b3f6adcebbfe24f3b3024b844f655ba8f391ce051728ea6044eba94017e3'],
};
// Registry SHA-512 verified. 0.56.0 drops the queue migration interface
// and avoids slash commands in model-facing copy. The native session and
// review hooks still take the same workflow and Validator transforms.
const REVIEWED_0560 = {
  ...REVIEWED_05513,
  'src/command-registration.ts': ['32a49416fa0349b585496a54f56f12fcc49c6e7029f70eb973809b42cb9995f0'],
  'src/command.ts': ['cbe366605232a8bc5bb2295ed79a55f0d3f0dc30920434cda67249e4a6a19189'],
  'src/commands.ts': ['0f5d8e88b0cb58594e34fe9576c93100bb99900d94582e1deaf083f55f1fd2fe', '6e6aefeb708efc37ff0a520056d9fc5dd5e3a9fa9cf7efa3bd203d56c379d429'],
  'src/lifecycle.ts': ['0921fc8e2f16b3807a832429661450ee6afe9e5a89cbbe8fedcafce6881dcc1e', '649b18f3618f2fee23c44c9a5e8089e6e733309ea79f4499599121cf1294aac8'],
  'src/persistence.ts': ['bc0b3f05ca31a09f0aca149c4b2ff86de348de7a6533b70beff85f3dd02c13ef', '13bce2b7522ad8800d11d413a29a1aaf2df13641dad39faf958f2ba42645517c'],
  'src/prompts.ts': ['fdc074cc685d8c8a3c9e322433bebf417a31a4f43056ff9a6f46c74fa5729025', '11c9e0e3148ff8c0754fc75c6137836fc4b4c36063dfdb068083d8bb50de021b'],
  'src/runtime.ts': ['07b6962ab0e9edc9a8a79c92eb0ef3552f040e0c693f8a00e60ab6be09df5c2f', '571f352aa0c0605ecf96e84d01c5ad1be7159db790707e956ae9174cdfb03257'],
  'src/settings.ts': ['020f01027b1f10d45f396561791d60e5e47e9469c65b3ecdcc59a7d92c60235e', '5f4b4b777aa440c44405dac9effdeae528357e6147a97acb67c27a772f6bfd82'],
  'src/tools.ts': ['8e152854b06665139f1c71a52f535adce16e238b7169105e3fbead25bcc9af36', '93371ca1badd4d7b0c61302d3ae7b849a6892bea028886f822a7afdaa2df6bd4'],
};
// Native continuation tickets and optional post-completion reports.
const REVIEWED_0583 = {
  ...REVIEWED_0560,
  'src/completion-summary.ts': ['2d76cffd383f8d9af95050a0726b1d8dea425fbc170f28fb5a73ed377b9c08f8'],
  'src/continuation.ts': ['d18e1d58e9d25806f698bec04dfe73608ade007fce1af1cf9f95c878cb117335'],
  'src/lifecycle.ts': ['3ba5149066d8c5082ab57c5925130f449908bdaa6597799e3616404f6e6d097a', '636af6a2e8b691cc800d9831e877d0960d9c71e3073da8a81155f349fa4ea039'],
  'src/markers.ts': ['92aed2507a92df786727af7e1fa9fcc6924b7016356e27924a137fed0f0f253e'],
  'src/prompts.ts': ['426bb47787fb0988df986fd7d222ce125155dca44e200d4172b87cbc41278da2', 'd201a09f167358b95b595d10a8304a2924fba6ef79c47fb48df6a8fa2585daf6'],
  'src/runtime.ts': ['d70627ba09c5fbd2c1b3aa8a4f7073601df0d9ce7f31bacae9b84a05a0d4dcce', '8c8175b173efc126b1a203a862ef8939932a148379a41d5a9a7afa5214268fe8'],
  'src/settings-ui.ts': ['8ba6fa8362a387704d89e19629a06eff04b8bcf395ea638439eadd3d9bd91c91'],
  'src/settings.ts': ['864d585dbc65522fcadadb8a1ac36ef8ed68f7f761847f99ab015c8aefa1ddae', 'f8603bd1ab2ae20a3ad9a0a40fc0652c96addd83c8925e20644b341007676b7b'],
  'src/tool-policy.ts': ['48fc69a6865239c519da6be1bae15ca8b12b8a0eb7e3453b7194caf9d8218565', '590e2e4cc9e7997d34a2ba5e8b6e6c78cfdbeda3f98f10ab54522390f39fae05'],
  'src/tools.ts': ['f3d29656c6deb794a9ef64d38d5609d076dd9e15decdc1e910c70f6b8e5712d8', 'e8fc69a396eb8dee82270f386ccc9b2fb346a2e5f81dd76469989fcb98f6b0f9'],
  'templates/summary.md': ['e2fcc8d5d35c339e1c3af7e3e2b0c43e9ce56dda6407345bafe2889f9de9e637'],
};
// Registry SHA-512 verified. Preserve native editor handoff and session-owned
// rollback of rejected objective changes alongside hidden prompt delivery.
const REVIEWED_0584 = {
  ...REVIEWED_0583,
  'src/accounting.ts': ['8804e7f1713e0323043ec279ea253a93cf17aba50c774d1ceef962cdae08c457'],
  'src/command-registration.ts': ['30c77b8279e4e1bead975039794591569a96d9382afdc101a3ca72771b3c2a09'],
  'src/commands.ts': ['8693ae86f67c644b58efe8dbf33027f6d608ac758d4181fe0c424ff6ac764c30', 'd86842a0b20720fccddc592a61a046e1079b1f1050715da0f81335e9cf798cb5', '9fcda332e6b8c220f5b78385349c49be1dd60e67d6d41eaccbc5c4b729d30dd6'],
  'src/goal.ts': ['951aa713511114d5004b45a12884b1de1adddd660aa681fe7788464f128bbf81', 'fc7d9dda472083a040297290f7d0328cd9111bed025bc0a0f018d04e3d8288a6'],
  'src/lifecycle.ts': ['daa07f2ca06e78f3d974277a8d60f61a5d45709d0dc2bb32d222aaf93d1f8ea3', '698665196bf9a216e9328a905819d7cf93467c04d91cc53c864ecac8bc8bc0d1'],
  'src/menu.ts': ['ec877831cefca3d7d318f7e6519d31f6dc07d4ed8c2e40296e69c5af7d6f8b14'],
  'src/run-protocol.ts': ['367d741adf5abb656b0a90d9a8299d786fb504dca93ccd4adde711cfba0e4e81'],
  'src/runtime.ts': ['c0a275d533d34ada80ba917a9cd8b8191fb75a889dd8f6f580501e160c4a2c5e', 'afcbee7997176a663f7bdee1a8d0cf2146372a481c8a4a3b204c24dc211f8d6a'],
  'src/settings-ui.ts': ['56aeed3da72f9eeb1efdd662c0936c6adbcda20625c6407b0791498c32f39b2b'],
  'src/settings.ts': ['5e207a53c78a0921ceed6b321a9d4e8b3d0c182128ace04844f6e41b0a1d139f', '665c407e358042aa5fac1e4595d8c251807f400ce8e70164d3c16406b5fe3ee9'],
  'src/usage-reset.ts': ['aa553526f3f17f53cc159898f897145114b1c76c0bc515367eb5dc4e26a4766a'],
  'src/wait-renderer.ts': ['1b3d1088730dc3f4c17ea31fc02d7f680125523f96cc8bbb039cf6b7269e5ac2'],
};
const WORKFLOW_REVIEWED_GOAL = {
  '0.55.5': REVIEWED_0555,
  '0.55.11': REVIEWED_05511,
  '0.55.12': REVIEWED_05512,
  '0.55.13': REVIEWED_05513,
  '0.56.0': REVIEWED_0560,
  '0.58.3': REVIEWED_0583,
  '0.58.4': REVIEWED_0584,
};
function validateReviewedGoal(directory, profile) {
  for (const [path, reviewed] of Object.entries(profile)) {
    const fullPath = join(directory, path);
    const info = lstatSync(fullPath);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Unsafe Goal source path: ${path}`);
    const digest = createHash('sha256').update(readFileSync(fullPath)).digest('hex');
    if (!reviewed.includes(digest)) throw new Error(`Goal source digest changed: ${path}`);
  }
}

export const PATCH_MARKER = 'CODEFLARE_GOAL_CONTROL_CHANNEL';
export const GOAL_ENTRYPOINT_PATCH_MARKER = 'CODEFLARE_GOAL_LIFECYCLE_COMMANDS';
export const TOOL_POLICY_PATCH_MARKER = 'CODEFLARE_GOAL_LAZY_TOOL_ACTIVATION';
export const COMMANDS_PATCH_MARKER = 'CODEFLARE_SUPPRESS_RESUME_PROMPT';
export const PROMPTS_PATCH_MARKER = 'CODEFLARE_COMPACT_GOAL_PROMPTS';
export const SETTINGS_PATCH_MARKER = 'CODEFLARE_GOAL_MIN_INTERVAL_SETTINGS';
export const RUNTIME_PATCH_MARKER = 'CODEFLARE_GOAL_MIN_INTERVAL_RUNTIME';
const STATUS_PATCH_MARKER = 'CODEFLARE_GOAL_COMPACT_STATUS';
export const RUNTIME_SETTLED_RESTART_MARKER = 'CODEFLARE_GOAL_SETTLED_RESTART';
export const CONTROL_CHANNEL = 'codeflare:pi-goal:control';

const CONTROL_BLOCK = `
\tlet codeflareControlCtx: StatusContext | undefined;
\tconst CODEFLARE_GOAL_CONTROL_CHANNEL = "${CONTROL_CHANNEL}";
\tpi.events.on(CODEFLARE_GOAL_CONTROL_CHANNEL, async (data: unknown) => {
\t\tconst request = data as {
\t\t\taction?: unknown;
\t\t\tgoalId?: unknown;
\t\t\taccepted?: () => void;
\t\t\trespond?: (result: { ok: boolean; goalId: string; status: string }) => void;
\t\t};
\t\tif (
\t\t\t(request.action !== "pause" && request.action !== "resume") ||
\t\t\ttypeof request.goalId !== "string" ||
\t\t\ttypeof request.respond !== "function"
\t\t) return;
\t\tconst respond = (ok: boolean, goalId: string, status: string) => {
\t\t\ttry { request.respond?.({ ok, goalId, status }); } catch {}
\t\t};
\t\tconst ctx = codeflareControlCtx;
\t\tconst goal = runtime.activeGoal;
\t\tif (!ctx || !goal || goal.id !== request.goalId) {
\t\t\trespond(false, request.goalId, goal?.status ?? "missing");
\t\t\treturn;
\t\t}
\t\tif (request.action === "pause") {
\t\t\tif (goal.status !== "active") {
\t\t\t\trespond(false, goal.id, goal.status);
\t\t\t\treturn;
\t\t\t}
\t\t\ttry { request.accepted?.(); } catch {}
\t\t\ttry {
\t\t\t\tcommands.pauseGoal(ctx, { abortTurn: false });
\t\t\t\tconst paused = runtime.activeGoal;
\t\t\t\trespond(paused?.id === goal.id && paused.status === "paused", goal.id, paused?.status ?? "missing");
\t\t\t} catch {
\t\t\t\trespond(false, goal.id, runtime.activeGoal?.status ?? "missing");
\t\t\t}
\t\t\treturn;
\t\t}
\t\tif (goal.status !== "paused") {
\t\t\trespond(false, goal.id, goal.status);
\t\t\treturn;
\t\t}
\t\ttry { request.accepted?.(); } catch {}
\t\ttry {
\t\t\tawait commands.resumeGoal(ctx, { sendPrompt: false });
\t\t\tconst resumed = runtime.activeGoal;
\t\t\trespond(Boolean(resumed && resumed.id !== goal.id && resumed.status === "active"), resumed?.id ?? goal.id, resumed?.status ?? "missing");
\t\t} catch {
\t\t\trespond(false, goal.id, runtime.activeGoal?.status ?? "missing");
\t\t}
\t});`;

const RUNTIME_DISPATCH_SOURCE = `\tdispatchContinuationIfSettled(ctx: StatusContext) {
\t\tconst intent = this.continuationIntent;
\t\tif (!intent) return false;
\t\tif (this.activeGoal?.status === "active" && !this.goalToolsAvailable()) {
\t\t\tthis.pauseGoalForUnavailableTools(ctx);
\t\t\treturn false;
\t\t}
\t\tif (
\t\t\t!this.activeGoal ||
\t\t\tthis.activeGoal.id !== intent.goalId ||
\t\t\tthis.activeGoal.status !== "active"
\t\t) {
\t\t\tthis.continuationIntent = undefined;
\t\t\treturn false;
\t\t}
\t\tif (this.enforceAutomaticTurnLimit(ctx, false) || this.enforceNoProgressLimit(ctx)) {
\t\t\treturn false;
\t\t}
\t\tif (ctx.isIdle?.() !== true || hasPendingMessages(ctx)) return false;

\t\tthis.continuationIntent = undefined;
\t\tthis.continuationDelivery = intent;
\t\ttry {
\t\t\tthis.pi.sendUserMessage(intent.prompt, { deliverAs: "followUp" });
\t\t\treturn true;
\t\t} catch (error) {
\t\t\tif (this.continuationDelivery?.marker === intent.marker) {
\t\t\t\tthis.continuationDelivery = undefined;
\t\t\t}
\t\t\tif (this.activeGoal?.id === intent.goalId && this.activeGoal.status === "active") {
\t\t\t\tthis.continuationIntent = intent;
\t\t\t}
\t\t\tctx.ui.notify(\`Goal prompt failed: \${formatError(error)}\`, "error");
\t\t\treturn false;
\t\t}
\t}`;

const RUNTIME_DISPATCH_SOURCE_049 = RUNTIME_DISPATCH_SOURCE.replace(
  'this.goalToolsAvailable()',
  'this.toolPolicy.toolsAvailable()',
);

const RUNTIME_NATIVE_SCHEDULER_SOURCE = `\tscheduleContinuationDispatch(ctx: StatusContext, goalId: string) {
\t\tthis.clearContinuationDispatchTimer();
\t\tconst generation = this.menuGeneration;
\t\tthis.continuationDispatchTimer = setTimeout(() => {
\t\t\tthis.continuationDispatchTimer = undefined;
\t\t\tif (
\t\t\t\tgeneration !== this.menuGeneration ||
\t\t\t\tthis.activeGoal?.id !== goalId ||
\t\t\t\t!this.ownsWorkflow(this.activeGoal)
\t\t\t) {
\t\t\t\treturn;
\t\t\t}
\t\t\tthis.dispatchContinuationIfSettled(ctx);
\t\t}, 0);
\t}`;

const RUNTIME_NATIVE_SCHEDULER_PATCH = `\tscheduleContinuationDispatch(ctx: StatusContext, goalId: string) {
\t\tif (this.continuationDispatchTimer) return false;
\t\tconst generation = this.menuGeneration;
\t\tconst marker = this.continuationIntent?.marker;
\t\tlet remainingMs = this.settings.continuationLimits.minIntervalMs;
\t\tconst armTimer = () => {
\t\t\tconst delayMs = Math.min(remainingMs, 2_147_483_647);
\t\t\tthis.continuationDispatchTimer = setTimeout(() => {
\t\t\t\tthis.continuationDispatchTimer = undefined;
\t\t\t\tif (
\t\t\t\t\tgeneration !== this.menuGeneration ||
\t\t\t\t\tthis.continuationIntent?.marker !== marker ||
\t\t\t\t\tthis.activeGoal?.id !== goalId ||
\t\t\t\t\t!this.ownsWorkflow(this.activeGoal)
\t\t\t\t) {
\t\t\t\t\treturn;
\t\t\t\t}
\t\t\t\tremainingMs -= delayMs;
\t\t\t\tif (remainingMs > 0) {
\t\t\t\t\tarmTimer();
\t\t\t\t\treturn;
\t\t\t\t}
\t\t\t\tthis.dispatchContinuationIfSettled(ctx, { intervalElapsed: true });
\t\t\t}, delayMs);
\t\t};
\t\tarmTimer();
\t\treturn true;
\t}`;

const RUNTIME_DISPATCH_PATCH = `\tdispatchContinuationIfSettled(ctx: StatusContext) {
\t\tconst intent = this.continuationIntent;
\t\tif (!intent) return false;

\t\tconst isEligible = () => {
\t\t\tif (this.continuationIntent?.marker !== intent.marker) return false;
\t\t\tif (this.activeGoal?.status === "active" && !this.goalToolsAvailable()) {
\t\t\t\tthis.pauseGoalForUnavailableTools(ctx);
\t\t\t\treturn false;
\t\t\t}
\t\t\tif (
\t\t\t\t!this.activeGoal ||
\t\t\t\tthis.activeGoal.id !== intent.goalId ||
\t\t\t\tthis.activeGoal.status !== "active"
\t\t\t) {
\t\t\t\tif (this.continuationIntent?.marker === intent.marker) {
\t\t\t\t\tthis.continuationIntent = undefined;
\t\t\t\t}
\t\t\t\treturn false;
\t\t\t}
\t\t\tif (this.enforceAutomaticTurnLimit(ctx, false) || this.enforceNoProgressLimit(ctx)) {
\t\t\t\treturn false;
\t\t\t}
\t\t\treturn ctx.isIdle?.() === true && !hasPendingMessages(ctx);
\t\t};

\t\tconst deliver = () => {
\t\t\tif (!isEligible()) return false;
\t\t\tthis.continuationIntent = undefined;
\t\t\tthis.continuationDelivery = intent;
\t\t\ttry {
\t\t\t\tthis.pi.sendUserMessage(intent.prompt, { deliverAs: "followUp" });
\t\t\t\treturn true;
\t\t\t} catch (error) {
\t\t\t\tif (this.continuationDelivery?.marker === intent.marker) {
\t\t\t\t\tthis.continuationDelivery = undefined;
\t\t\t\t}
\t\t\t\tif (this.activeGoal?.id === intent.goalId && this.activeGoal.status === "active") {
\t\t\t\t\tthis.continuationIntent = intent;
\t\t\t\t}
\t\t\t\tctx.ui.notify(\`Goal prompt failed: \${formatError(error)}\`, "error");
\t\t\t\treturn false;
\t\t\t}
\t\t};

\t\tif (!isEligible()) return false;
\t\tconst minIntervalMs = this.settings.continuationLimits.minIntervalMs;
\t\tif (minIntervalMs === 0) return deliver();
\t\tthis.clearContinuationTimer(); // CODEFLARE_GOAL_SETTLED_RESTART

\t\tconst menuGeneration = this.menuGeneration;
\t\tconst marker = intent.marker;
\t\tlet remainingMs = minIntervalMs;
\t\tconst armTimer = () => {
\t\t\tconst delayMs = Math.min(remainingMs, 2_147_483_647);
\t\t\tthis.continuationTimer = setTimeout(() => {
\t\t\t\tthis.continuationTimer = undefined;
\t\t\t\tconst currentGoal = this.activeGoal;
\t\t\t\tif (
\t\t\t\t\tthis.menuGeneration !== menuGeneration ||
\t\t\t\t\tthis.continuationIntent?.marker !== marker ||
\t\t\t\t\t!currentGoal ||
\t\t\t\t\tcurrentGoal.id !== intent.goalId ||
\t\t\t\t\tcurrentGoal.status !== "active"
\t\t\t\t) {
\t\t\t\t\tif (
\t\t\t\t\t\tthis.continuationIntent?.marker === marker &&
\t\t\t\t\t\t(!currentGoal || currentGoal.id !== intent.goalId || currentGoal.status !== "active")
\t\t\t\t\t) {
\t\t\t\t\t\tthis.continuationIntent = undefined;
\t\t\t\t\t}
\t\t\t\t\treturn;
\t\t\t\t}
\t\t\t\tremainingMs -= delayMs;
\t\t\t\tif (remainingMs > 0) {
\t\t\t\t\tarmTimer();
\t\t\t\t\treturn;
\t\t\t\t}
\t\t\t\tdeliver();
\t\t\t}, delayMs);
\t\t};
\t\tarmTimer();
\t\treturn false;
\t}`;

function replaceOnce(source, search, replacement, label) {
  const count = source.split(search).length - 1;
  if (count !== 1) throw new Error(`${label} anchor count ${count}; expected 1`);
  return source.replace(search, replacement);
}

function isCompleteMarkedPatch(source, marker, required, label) {
  if (!source.includes(marker)) return false;
  const missing = required.filter((anchor) => !source.includes(anchor));
  if (missing.length > 0) {
    throw new Error(`${label} marker is present but ${missing.length} patched anchor(s) are missing`);
  }
  return true;
}

export function patchPiGoalCommandsSource(source) {
  const usesStopActiveGoal = source.includes('this.runtime.stopActiveGoal(ctx, {');
  if (
    isCompleteMarkedPatch(
      source,
      COMMANDS_PATCH_MARKER,
      [
        'options: { abortTurn?: boolean } = {}',
        usesStopActiveGoal
          ? 'abortTurn: options.abortTurn,'
          : 'if (options.abortTurn !== false) abortCurrentTurn(ctx);',
        'options: { sendPrompt?: boolean } = {}',
        'options.sendPrompt === false || await',
      ],
      'resume command',
    )
  ) return source;
  let patched = replaceOnce(
    source,
    '\tpauseGoal(ctx: StatusContext) {',
    '\tpauseGoal(ctx: StatusContext, options: { abortTurn?: boolean } = {}) {',
    'pause command signature',
  );
  if (usesStopActiveGoal) {
    patched = replaceOnce(
      patched,
      [
        '\t\tconst stoppedGoal = this.runtime.stopActiveGoal(ctx, {',
        '\t\t\tkind: "explicit_pause",',
        '\t\t\texpectedGoalId: this.runtime.activeGoal.id,',
        '\t\t});',
      ].join('\n'),
      [
        '\t\tconst stoppedGoal = this.runtime.stopActiveGoal(ctx, {',
        '\t\t\tkind: "explicit_pause",',
        '\t\t\texpectedGoalId: this.runtime.activeGoal.id,',
        '\t\t\tabortTurn: options.abortTurn,',
        '\t\t});',
      ].join('\n'),
      'pause command stop request',
    );
  } else {
    patched = replaceOnce(
      patched,
      [
        '\t\tthis.runtime.blockStaleGoalToolCalls();',
        '\t\tabortCurrentTurn(ctx);',
        '\t\tthis.runtime.activeGoal = transitionGoal(this.runtime.activeGoal, "paused");',
      ].join('\n'),
      [
        '\t\tthis.runtime.blockStaleGoalToolCalls();',
        '\t\tif (options.abortTurn !== false) abortCurrentTurn(ctx);',
        '\t\tthis.runtime.activeGoal = transitionGoal(this.runtime.activeGoal, "paused");',
      ].join('\n'),
      'pause command turn abort',
    );
  }
  patched = replaceOnce(
    patched,
    '\tasync resumeGoal(ctx: StatusContext) {',
    `\tasync resumeGoal(ctx: StatusContext, options: { sendPrompt?: boolean } = {}) { // ${COMMANDS_PATCH_MARKER}`,
    'resume command signature',
  );
  patched = replaceOnce(
    patched,
    [
      '\t\tconst sent = await this.runtime.sendOwnedGoalPrompt(',
      '\t\t\tctx,',
      '\t\t\tresumedGoal.id,',
      '\t\t\tbuildResumePrompt(resumedGoal, stoppedStatus),',
      '\t\t);',
    ].join('\n'),
    [
      '\t\tconst sent = options.sendPrompt === false || await this.runtime.sendOwnedGoalPrompt(',
      '\t\t\tctx,',
      '\t\t\tresumedGoal.id,',
      '\t\t\tbuildResumePrompt(resumedGoal, stoppedStatus),',
      '\t\t);',
    ].join('\n'),
    'resume continuation prompt',
  );
  return patched;
}

// The 0.58.4 menu and slash command share startGoal. Keep its ownership,
// activation and rollback paths; replace only the choice of incumbent.
const replacementQuestion = String.raw`    let automaticReplacement = false;
    if (existingGoal) {
      const context = ctx as import("@earendil-works/pi-coding-agent").ExtensionContext;
      const ownsDialog = captureMenuOwnership(this.runtime, context);
      const signal = this.runtime.menuController.signal;
      const previousStatus = existingGoal.status;
      const previousText = existingGoal.text;
      const title = "Replace the current goal?";
      // Leave space in Pi Web's 1,000 UTF-16 unit limit for the RPC custom-answer
      // step, which repeats the options. Only abbreviate the display, never the submitted objective.
      const preview = (value: string) => {
        const text = safeGoalMenuText(value, 4_000);
        return context.mode === "rpc" && text.length > 320 ? text.slice(0, 319).replace(/[\uD800-\uDBFF]$/, "") + "…" : text;
      };
      const question = title + "\n\nCurrent goal:\n" + preview(previousText)
        + "\n\nNew goal:\n" + preview(objective);
      const replace = "Replace goal", keep = "Keep current goal";
      let result;
      try {
        const { askCommandQuestion } = await import("@juicesharp/rpiv-ask-user-question");
        if (!isCurrent() || !ownsDialog()) return;
        result = await askCommandQuestion(this.runtime.pi, context, {
          header: "Goal", question, options: [
            { label: replace, description: "Start working on the new objective." },
            { label: keep, description: "Leave the existing objective unchanged." },
          ],
        }, request ? AbortSignal.any([signal, request.signal]) : signal);
      } catch {
        if (isCurrent() && ownsDialog()) notifyTerminal(ctx.ui, "Goal questionnaire unavailable. No change made.", "warning");
        return;
      }
      if (!isCurrent() || !ownsDialog()) return;
      if (this.runtime.activeGoal?.id !== previousId || this.runtime.activeGoal?.status !== previousStatus
        || this.runtime.activeGoal.text !== previousText) {
        notifyTerminal(ctx.ui, "The active goal changed while confirmation was open. Try again.", "warning");
        return;
      }
      const details = result?.details;
      const answer = details?.answers?.length === 1 && details.answers[0];
      if (!answer || details.cancelled !== false || details.error || answer.questionIndex !== 0
        || answer.question !== question || answer.kind !== "option" || (answer.answer !== replace && answer.answer !== keep)) return;
      automaticReplacement = answer.automatic === true;
      if (context.mode === "rpc") {
        // A command has no tool result. Persist the choice, not private objectives or free-form notes.
        try {
          this.runtime.pi.appendEntry("codeflare-questionnaire-result", { cancelled: false,
            answers: [{ question: title, kind: "option", answer: answer.answer, automatic: automaticReplacement }],
            codeflareDialogIds: details.codeflareDialogIds });
        } catch { /* Display history is not execution authority. */ }
      }
      if (answer.answer !== replace) {`;

function patchGoalReplacement(source) {
  if (!source.includes('const ownsActivation =') || source.includes('let automaticReplacement = false;')) return source;
  const start = source.indexOf('\t\tif (existingGoal) {\n\t\t\tconst shouldReplace = await ctx.ui.confirm(');
  const end = '\t\t\tif (!shouldReplace) {';
  const stop = source.indexOf(end, start);
  if (start < 0 || stop < start) throw new Error('Goal replacement confirmation layout changed');
  const prompt = replacementQuestion.replace(/^(?:  )+/gm, indent => '\t'.repeat(indent.length / 2));
  let patched = replaceOnce(source, source.slice(start, stop + end.length), prompt, 'Goal replacement confirmation');
  patched = replaceOnce(patched, '\tblocksStaleGoalToolCalls,', '\tcaptureMenuOwnership,\n\tblocksStaleGoalToolCalls,', 'Goal dialog ownership');
  return replaceOnce(patched, 'existingGoal ? "Goal replaced" : "Goal started"',
    'automaticReplacement ? "Goal replaced automatically" : existingGoal ? "Goal replaced" : "Goal started"', 'Goal choice provenance');
}

function patchProgressActivationCommands(source) {
  const marker = 'CODEFLARE_GOAL_PROGRESS_ACTIVATION';
  const start = '\t\tthis.runtime.noteGoalProgressActivation(startedGoal.id);';
  const resume = '\t\tthis.runtime.noteGoalProgressActivation(resumedGoal.id);';
  if (isCompleteMarkedPatch(source, marker, [start, resume], 'Goal progress activation commands')) return source;
  // 0.58.4 rechecks ownership after publishing status. Do not mark an
  // activation which a reentrant listener has already replaced or paused.
  const activated = source.includes('const ownsActivation =')
    ? '\t\tif (isCurrent()) this.runtime.updateStatus(ctx, startedGoal);\n\t\tif (!ownsActivation()) return;'
    : '\t\tthis.runtime.updateStatus(ctx, startedGoal);';
  let patched = replaceOnce(source, activated, `${activated}\n${start} // ${marker}`, 'new Goal activation');
  patched = replaceOnce(patched,
    '\t\tconst resumedGoal = this.runtime.activeGoal;\n\t\tconst sent = options.sendPrompt',
    `\t\tconst resumedGoal = this.runtime.activeGoal;\n${resume}\n\t\tconst sent = options.sendPrompt`, 'resumed Goal activation');
  return patched;
}

export function patchPiGoalPromptsSource(source) {
  if (
    isCompleteMarkedPatch(
      source,
      PROMPTS_PATCH_MARKER,
      [
        'Do not stop at a plan or partial result.',
        '<external_wait_reason>',
      ],
      'Goal prompts',
    )
  ) return source;
  let patched = replaceOnce(
    source,
    'import { MIN_GOAL_WAIT_DELAY_MS } from "./wait.js";',
    `// ${PROMPTS_PATCH_MARKER}`,
    'Goal wait import',
  );
  patched = replaceOnce(
    patched,
    [
      'function goalModeRules(goalLabel: string) {',
      '\treturn [',
      '\t\t"Goal-mode rules:",',
      '\t\t"- Preserve the full objective across turns; do not redefine success around a narrower, safer, smaller, merely compatible, or easier-to-test result.",',
      '\t\t"- Derive concrete requirements from the objective and any referenced files, plans, specifications, issues, or user instructions.",',
      '\t\t"- Treat the current worktree, command output, tests, runtime behavior, PR state, rendered artifacts, and external state as authoritative. Previous conversation, plans, and summaries are context, not proof; inspect the current state before relying on them.",',
      '\t\t`- Keep working until ${goalLabel} is completely resolved end-to-end. Do not stop at analysis, a plan, TODO list, partial fixes, or suggested next steps.`,',
      '\t\t"- Autonomously implement and verify the work. If a tool fails, try reasonable alternatives instead of yielding early.",',
      '\t\t"- Before completion, treat completion as unproven and audit requirement by requirement. For every explicit requirement, artifact, command, test, gate, invariant, and deliverable, inspect authoritative evidence and match verification scope to requirement scope.",',
      '\t\t"- Weak, indirect, missing, or merely consistent evidence is not enough; gather stronger evidence and keep working.",',
      '\t\t`- Only call the goal_complete tool after evidence proves every requirement of ${goalLabel} is satisfied and no required work remains. Pass this exact goal_id and never reuse an id from an older, stopped, replaced, or cleared turn.`,',
      '\t\t"- Use goal_blocked only at a true impasse after the same blocker recurs for at least three consecutive goal turns, with concrete evidence that user or external action is required. Never use it merely because work is hard, slow, uncertain, incomplete, needs ordinary clarification, or hit a recoverable failure.",',
      '\t\t"- After a blocked goal is resumed, start a fresh three-turn blocker audit before using goal_blocked again.",',
      ...(source.includes('Do not busy-wait') ? ['\t\t"- Do not busy-wait with sleep loops or repeatedly poll status or logs while waiting for external work.",'] : []),
      '\t\t"- When progress genuinely depends on a later external event, first arrange a non-goal wake message, then call goal_wait with the exact current goal_id to keep the goal active without automatic continuation. Use resume_after_ms only as a bounded safety wake-up, not as a polling interval.",',
      source.includes("omitting resume_after_ms uses the configured default wait deadline")
        ? '\t\t`- Prefer longer goal_wait deadlines measured in minutes to avoid busy polling. Requests below ${MIN_GOAL_WAIT_DELAY_MS}ms are clamped to ${MIN_GOAL_WAIT_DELAY_MS}ms, and omitting resume_after_ms uses the configured default wait deadline (normally five minutes). If the default is Off, an omitted delay waits for external input or explicit resume.`,'
        : '\t\t`- Prefer longer goal_wait deadlines measured in minutes to avoid busy polling. Requests below ${MIN_GOAL_WAIT_DELAY_MS}ms are clamped to ${MIN_GOAL_WAIT_DELAY_MS}ms, and omitting resume_after_ms keeps the goal quiet until external input or explicit resume.`,',
      source.includes('Combining it with other tool calls')
        ? '\t\t"- Call goal_wait alone. Combining it with other tool calls rejects the entire batch. Do not use it for ordinary unfinished work, and do not use goal_blocked for a recoverable external wait.",'
        : '\t\t"- Call goal_wait alone because parallel sibling tools can prevent immediate turn termination. Do not use it for ordinary unfinished work, and do not use goal_blocked for a recoverable external wait.",',
      '\t\t"- If the goal is incomplete at the end of a turn and goal_wait was not accepted, expect automatic continuation and keep working from the current state.",',
      '\t].join("\\n");',
      '}',
    ].join('\n'),
    [
      'function goalModeRules(goalLabel: string) {',
      '\treturn [',
      '\t\t"Goal-mode rules:",',
      '\t\t`- Continue until ${goalLabel} is complete; preserve its full scope and verify authoritative state.`,',
      '\t\t"- Do not stop at a plan or partial result.",',
      '\t\t`- Call goal_complete only after every requirement of ${goalLabel} is verified and no work remains.`,',
      '\t\t"- If progress needs user input or an external event, state the required action and stop the turn.",',
      '\t].join("\\n");',
      '}',
    ].join('\n'),
    'Goal mode rules',
  );
  patched = replaceOnce(
    patched,
    '<goal_wait_reason>\\n${escapeXmlText(waitingReason)}\\n</goal_wait_reason>',
    '<external_wait_reason>\\n${escapeXmlText(waitingReason)}\\n</external_wait_reason>',
    'waiting reason tag',
  );
  return patched;
}

export function patchPiGoalSource(source) {
  if (
    isCompleteMarkedPatch(
      source,
      PATCH_MARKER,
      [CONTROL_CHANNEL, 'codeflareControlCtx = ctx;', 'codeflareControlCtx = undefined;'],
      'review control',
    )
  ) return source;
  let patched = replaceOnce(
    source,
    '\tconst runController = new GoalRunController(runtime, commands);\n\trunController.register(pi);',
    `\tconst runController = new GoalRunController(runtime, commands);\n\trunController.register(pi);${CONTROL_BLOCK}`,
    'controller registration',
  );
  patched = replaceOnce(
    patched,
    '\tpi.on("session_start", async (_event, ctx) => {\n\t\truntime.replaceMenuSession();',
    '\tpi.on("session_start", async (_event, ctx) => {\n\t\tcodeflareControlCtx = ctx;\n\t\truntime.replaceMenuSession();',
    'session start',
  );
  patched = replaceOnce(
    patched,
    '\tpi.on("session_shutdown", (_event, ctx) => {\n\t\trunController.unbindSession();',
    '\tpi.on("session_shutdown", (_event, ctx) => {\n\t\tcodeflareControlCtx = undefined;\n\t\trunController.unbindSession();',
    'session shutdown',
  );
  return patched;
}

export function patchPiGoalEntrypointSource(source) {
  if (
    isCompleteMarkedPatch(
      source,
      GOAL_ENTRYPOINT_PATCH_MARKER,
      ['registerGoalLifecycle(pi, runtime, runController, commands, options);'],
      'Goal lifecycle command wiring',
    )
  ) return source;
  return replaceOnce(
    source,
    'registerGoalLifecycle(pi, runtime, runController, options);',
    `registerGoalLifecycle(pi, runtime, runController, commands, options); // ${GOAL_ENTRYPOINT_PATCH_MARKER}`,
    'Goal lifecycle command wiring',
  );
}

export function patchPiGoalToolPolicySource(source) {
  if (
    isCompleteMarkedPatch(
      source,
      TOOL_POLICY_PATCH_MARKER,
      ['pi.setActiveTools([...active, ...missing]);'],
      'Goal lazy tool activation',
    )
  ) return source;
  return replaceOnce(
    source,
    `export function assertGoalToolsAvailable(pi: Pick<ExtensionAPI, "getActiveTools">) {
\tif (goalToolsAvailable(pi)) return;
\tthrow new Error(
\t\t"goal_complete and goal_blocked are unavailable; include them in the active tool allowlist or leave the restrictive tool mode first.",
\t);
}`,
    `export function assertGoalToolsAvailable(
\tpi: Pick<ExtensionAPI, "getActiveTools" | "setActiveTools">,
) {
\tconst active = pi.getActiveTools();
\tconst activeSet = new Set(active);
\tconst missing = GOAL_TOOL_NAMES.filter((name) => !activeSet.has(name));
\tif (missing.length > 0) pi.setActiveTools([...active, ...missing]); // ${TOOL_POLICY_PATCH_MARKER}
\tif (goalToolsAvailable(pi)) return;
\tthrow new Error(
\t\t"goal_complete and goal_blocked are unavailable; include them in the active tool allowlist or leave the restrictive tool mode first.",
\t);
}`,
    'Goal lazy tool activation',
  );
}

function shutdownAnchor(source) {
  // 0.58.4 uses the shutdown reason to retire the editor handoff on quit.
  const event = source.includes('runtime.editorHandoff.retired = true;') ? 'event' : '_event';
  return `\tpi.on("session_shutdown", (${event}, ctx) => {`;
}

export function patchPiGoalLifecycleSource(source) {
  if (
    isCompleteMarkedPatch(
      source,
      PATCH_MARKER,
      [
        CONTROL_CHANNEL,
        'commands: GoalCommandController,',
        'codeflareControlCtx = ctx;',
        'codeflareControlCtx = undefined;',
      ],
      'review control',
    )
  ) return source;
  let patched = replaceOnce(
    source,
    'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";',
    'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";\nimport type { GoalCommandController } from "./commands.js";',
    'lifecycle command import',
  );
  patched = replaceOnce(
    patched,
    '\trunController: GoalRunController,\n\toptions: GoalLifecycleOptions = {},',
    '\trunController: GoalRunController,\n\tcommands: GoalCommandController,\n\toptions: GoalLifecycleOptions = {},',
    'lifecycle command parameter',
  );
  patched = replaceOnce(
    patched,
    source.includes('\tlet sessionActive = true;')
      ? '\tlet sessionActive = true;'
      : ') {\n\tpi.on("session_start", async (_event, ctx) => {',
    source.includes('\tlet sessionActive = true;')
      ? `${CONTROL_BLOCK}\n\tlet sessionActive = true;`
      : `) {${CONTROL_BLOCK}\n\n\tpi.on("session_start", async (_event, ctx) => {`,
    'lifecycle registration',
  );
  patched = replaceOnce(
    patched,
    '\tpi.on("session_start", async (_event, ctx) => {',
    '\tpi.on("session_start", async (_event, ctx) => {\n\t\tcodeflareControlCtx = ctx;',
    'session start',
  );
  const shutdown = shutdownAnchor(source);
  patched = replaceOnce(patched, shutdown, `${shutdown}\n\t\tcodeflareControlCtx = undefined;`, 'session shutdown');
  return patched;
}

export function patchPiGoalSettingsSource(source) {
  if (
    isCompleteMarkedPatch(
      source,
      SETTINGS_PATCH_MARKER,
      [
        source.includes(PROGRESS_MARKER)
          ? 'automaticTurns: null, noProgressTurns: 5, minIntervalMs: 180000'
          : 'minIntervalMs: 0',
        'normalizeMinIntervalMs(',
        'minIntervalMs: normalized.continuationLimits.minIntervalMs',
      ],
      'continuation settings',
    )
  ) return source;

  let patched = replaceOnce(
    source,
    [
      '\tcontinuationLimits: {',
      '\t\tautomaticTurns: ContinuationLimit;',
      '\t\tnoProgressTurns: ContinuationLimit;',
      '\t};',
    ].join('\n'),
    [
      '\tcontinuationLimits: {',
      '\t\tautomaticTurns: ContinuationLimit;',
      '\t\tnoProgressTurns: ContinuationLimit;',
      `\t\tminIntervalMs: number; // ${SETTINGS_PATCH_MARKER}`,
      '\t};',
    ].join('\n'),
    'continuation settings interface',
  );
  const defaultAutomaticTurns = source.includes(
    '\tcontinuationLimits: { automaticTurns: 25, noProgressTurns: 3 },',
  ) ? '25' : 'null';
  patched = replaceOnce(
    patched,
    `\tcontinuationLimits: { automaticTurns: ${defaultAutomaticTurns}, noProgressTurns: 3 },`,
    `\tcontinuationLimits: { automaticTurns: ${defaultAutomaticTurns}, noProgressTurns: 3, minIntervalMs: 0 },`,
    'continuation settings default',
  );
  patched = replaceOnce(
    patched,
    [
      '\tconst noProgressTurns = continuationLimitsValue',
      '\t\t? normalizeContinuationLimit(',
      '\t\t\t\tReflect.get(continuationLimitsValue, "noProgressTurns"),',
      '\t\t\t\tDEFAULT_GOAL_SETTINGS.continuationLimits.noProgressTurns,',
      '\t\t\t)',
      '\t\t: DEFAULT_GOAL_SETTINGS.continuationLimits.noProgressTurns;',
      '\tif (automaticTurns === undefined || noProgressTurns === undefined) return undefined;',
    ].join('\n'),
    [
      '\tconst noProgressTurns = continuationLimitsValue',
      '\t\t? normalizeContinuationLimit(',
      '\t\t\t\tReflect.get(continuationLimitsValue, "noProgressTurns"),',
      '\t\t\t\tDEFAULT_GOAL_SETTINGS.continuationLimits.noProgressTurns,',
      '\t\t\t)',
      '\t\t: DEFAULT_GOAL_SETTINGS.continuationLimits.noProgressTurns;',
      '\tconst minIntervalMs = continuationLimitsValue',
      '\t\t? normalizeMinIntervalMs(',
      '\t\t\t\tReflect.get(continuationLimitsValue, "minIntervalMs"),',
      '\t\t\t\tDEFAULT_GOAL_SETTINGS.continuationLimits.minIntervalMs,',
      '\t\t\t)',
      '\t\t: DEFAULT_GOAL_SETTINGS.continuationLimits.minIntervalMs;',
      '\tif (',
      '\t\tautomaticTurns === undefined ||',
      '\t\tnoProgressTurns === undefined ||',
      '\t\tminIntervalMs === undefined',
      '\t) return undefined;',
    ].join('\n'),
    'continuation settings normalization',
  );
  patched = replaceOnce(
    patched,
    '\t\tcontinuationLimits: { automaticTurns, noProgressTurns },',
    '\t\tcontinuationLimits: { automaticTurns, noProgressTurns, minIntervalMs },',
    'normalized continuation settings result',
  );
  const continuationLimitNormalizer = [
    'function normalizeContinuationLimit(',
    '\tvalue: unknown,',
    '\tfallback: ContinuationLimit,',
    '): ContinuationLimit | undefined {',
    '\tif (value === undefined) return fallback;',
    '\tif (value === null) return null;',
    '\treturn typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;',
    '}',
  ].join('\n');
  const compactContinuationLimitNormalizer = continuationLimitNormalizer.replace(
    'function normalizeContinuationLimit(\n\tvalue: unknown,\n\tfallback: ContinuationLimit,\n): ContinuationLimit | undefined {',
    'function normalizeContinuationLimit(value: unknown, fallback: ContinuationLimit): ContinuationLimit | undefined {',
  );
  patched = replaceOnce(
    patched,
    source.includes(compactContinuationLimitNormalizer) ? compactContinuationLimitNormalizer : continuationLimitNormalizer,
    [
      continuationLimitNormalizer,
      '',
      'function normalizeMinIntervalMs(',
      '\tvalue: unknown,',
      '\tfallback: number,',
      '): number | undefined {',
      '\tif (value === undefined) return fallback;',
      '\treturn typeof value === "number" && Number.isSafeInteger(value) && value >= 0',
      '\t\t? value',
      '\t\t: undefined;',
      '}',
    ].join('\n'),
    'continuation delay validator',
  );
  patched = replaceOnce(
    patched,
    [
      '\t\t\t\t...continuationLimits,',
      '\t\t\t\tautomaticTurns: normalized.continuationLimits.automaticTurns,',
      '\t\t\t\tnoProgressTurns: normalized.continuationLimits.noProgressTurns,',
      '\t\t\t},',
    ].join('\n'),
    [
      '\t\t\t\t...continuationLimits,',
      '\t\t\t\tautomaticTurns: normalized.continuationLimits.automaticTurns,',
      '\t\t\t\tnoProgressTurns: normalized.continuationLimits.noProgressTurns,',
      '\t\t\t\tminIntervalMs: normalized.continuationLimits.minIntervalMs,',
      '\t\t\t},',
    ].join('\n'),
    'saved continuation settings',
  );
  return patched;
}

export function patchPiGoalRuntimeSource(source) {
  const transactionalAbort = source.includes('private afterSettingsCommit(');
  const abort = transactionalAbort
    ? 'this.afterSettingsCommit(ctx, goal.id, () => abortCurrentTurn(ctx));'
    : 'abortCurrentTurn(ctx);';
  const usesConfigurablePauseRequest = source.includes(
    'stopActiveGoal(ctx: StatusContext, request: GoalStopRequest)',
  );
  const usesNativeContinuationScheduler = source.includes(
    'scheduleContinuationDispatch(ctx: StatusContext, goalId: string)',
  );
  if (
    isCompleteMarkedPatch(
      source,
      RUNTIME_PATCH_MARKER,
      [
        ...(usesNativeContinuationScheduler
          ? [
              `private continuationDispatchTimer?: NodeJS.Timeout; // ${RUNTIME_PATCH_MARKER}`,
              'let remainingMs = this.settings.continuationLimits.minIntervalMs;',
              'const delayMs = Math.min(remainingMs, 2_147_483_647);',
              'this.continuationIntent?.marker !== marker',
              'options: { intervalElapsed?: boolean } = {}',
              'if (this.settings.continuationLimits.minIntervalMs > 0) {',
              'this.clearContinuationDispatchTimer();',
              'return this.scheduleContinuationDispatch(ctx, intent.goalId);',
              'this.dispatchContinuationIfSettled(ctx, { intervalElapsed: true });',
            ]
          : [
              'const minIntervalMs = this.settings.continuationLimits.minIntervalMs;',
              'this.menuGeneration !== menuGeneration',
              'this.clearContinuationTimer();',
            ]),
        RUNTIME_SETTLED_RESTART_MARKER,
        ...(usesConfigurablePauseRequest
          ? [
              'kind: "explicit_pause"; expectedGoalId: string; abortTurn?: boolean',
              `if (request.abortTurn !== false) ${abort}`,
            ]
          : []),
      ],
      'continuation runtime',
    )
  ) return source;

  let patched = source;
  if (usesConfigurablePauseRequest) {
    patched = replaceOnce(
      patched,
      '| { kind: "explicit_pause"; expectedGoalId: string }',
      '| { kind: "explicit_pause"; expectedGoalId: string; abortTurn?: boolean }',
      'explicit pause request options',
    );
    patched = replaceOnce(
      patched,
      [
        '\t\t\tcase "explicit_pause":',
        '\t\t\t\tthis.recordGoalUsage(goal, ctx);',
        '\t\t\t\tthis.cancelContinuationWork();',
        '\t\t\t\tthis.clearGoalRecoveryForGoal(goal.id);',
        '\t\t\t\tthis.clearBudgetWrapUp();',
        '\t\t\t\tthis.blockStaleGoalToolCalls();',
        `\t\t\t\t${abort}`,
        '\t\t\t\tstatus = "paused";',
        '\t\t\t\tbreak;',
      ].join('\n'),
      [
        '\t\t\tcase "explicit_pause":',
        '\t\t\t\tthis.recordGoalUsage(goal, ctx);',
        '\t\t\t\tthis.cancelContinuationWork();',
        '\t\t\t\tthis.clearGoalRecoveryForGoal(goal.id);',
        '\t\t\t\tthis.clearBudgetWrapUp();',
        '\t\t\t\tthis.blockStaleGoalToolCalls();',
        `\t\t\t\tif (request.abortTurn !== false) ${abort}`,
        '\t\t\t\tstatus = "paused";',
        '\t\t\t\tbreak;',
      ].join('\n'),
      'explicit pause turn abort',
    );
  }

  if (usesNativeContinuationScheduler) {
    patched = replaceOnce(
      patched,
      '\tdispatchContinuationIfSettled(ctx: StatusContext) {',
      '\tdispatchContinuationIfSettled(\n\t\tctx: StatusContext,\n\t\toptions: { intervalElapsed?: boolean } = {},\n\t) {',
      'native continuation dispatcher options',
    );
    const ticketGuard = source.includes('ownsContinuation(ctx: StatusContext, ticket: ContinuationTicket)')
      ? ['\t\tif (this.continuationIntent !== intent || !this.ownsContinuation(ctx, intent)) return false;'] : [];
    patched = replaceOnce(
      patched,
      [
        '\t\tif (ctx.isIdle?.() !== true || hasPendingMessages(ctx)) return false;',
        ...ticketGuard,
        '',
        '\t\tthis.clearContinuationDispatchTimer();',
      ].join('\n'),
      [
        '\t\tif (ctx.isIdle?.() !== true || hasPendingMessages(ctx)) return false;',
        ...ticketGuard,
        '',
        '\t\tif (options.intervalElapsed !== true) {',
        '\t\t\tif (this.settings.continuationLimits.minIntervalMs > 0) {',
        `\t\t\t\tthis.clearContinuationDispatchTimer(); // ${RUNTIME_SETTLED_RESTART_MARKER}`,
        '\t\t\t\treturn this.scheduleContinuationDispatch(ctx, intent.goalId);',
        '\t\t\t}',
        '\t\t}',
        '',
        '\t\tthis.clearContinuationDispatchTimer();',
      ].join('\n'),
      'native continuation dispatch interval gate',
    );
    patched = replaceOnce(
      patched,
      '\tprivate continuationDispatchTimer?: NodeJS.Timeout;',
      `\tprivate continuationDispatchTimer?: NodeJS.Timeout; // ${RUNTIME_PATCH_MARKER}`,
      'native continuation scheduler marker',
    );
    const ticketScheduler = `\tscheduleContinuationDispatch(ctx: StatusContext, goalId: string) {
\t\tthis.clearContinuationDispatchTimer();
\t\tconst intent = this.continuationIntent;
\t\tif (!intent || intent.goalId !== goalId) return;
\t\tconst generation = this.menuGeneration;
\t\tthis.continuationDispatchTimer = setTimeout(() => {
\t\t\tif (generation !== this.menuGeneration || this.continuationIntent !== intent) return;
\t\t\tthis.continuationDispatchTimer = undefined;
\t\t\tthis.dispatchContinuationIfSettled(ctx);
\t\t}, 0);
\t}`;
    const compactScheduler = RUNTIME_NATIVE_SCHEDULER_SOURCE.replace(
      '\t\t\tif (\n\t\t\t\tgeneration !== this.menuGeneration ||\n\t\t\t\tthis.activeGoal?.id !== goalId ||\n\t\t\t\t!this.ownsWorkflow(this.activeGoal)\n\t\t\t) {',
      '\t\t\tif (generation !== this.menuGeneration || this.activeGoal?.id !== goalId || !this.ownsWorkflow(this.activeGoal)) {',
    );
    patched = replaceOnce(
      patched,
      source.includes(ticketScheduler) ? ticketScheduler : source.includes(compactScheduler) ? compactScheduler : RUNTIME_NATIVE_SCHEDULER_SOURCE,
      source.includes(ticketScheduler) ? RUNTIME_NATIVE_SCHEDULER_PATCH
        .replace('const marker = this.continuationIntent?.marker;', 'const intent = this.continuationIntent;\n\t\tif (!intent || intent.goalId !== goalId) return false;\n\t\tconst marker = intent.marker;')
        .replace('this.continuationDispatchTimer = undefined;', 'if (this.continuationIntent !== intent) return;\n\t\t\t\tthis.continuationDispatchTimer = undefined;')
        : RUNTIME_NATIVE_SCHEDULER_PATCH,
      'native continuation scheduler interval',
    );
    return patched;
  }

  patched = replaceOnce(
    patched,
    '\tcompletionStatusTimer?: NodeJS.Timeout;\n\tcontinuationIntent?: ContinuationTicket;',
    [
      '\tcompletionStatusTimer?: NodeJS.Timeout;',
      `\tcontinuationTimer?: NodeJS.Timeout; // ${RUNTIME_PATCH_MARKER}`,
      '\tcontinuationIntent?: ContinuationTicket;',
    ].join('\n'),
    'continuation timer state',
  );
  const dispatchSource = source.includes('this.toolPolicy.toolsAvailable()')
    ? RUNTIME_DISPATCH_SOURCE_049
    : RUNTIME_DISPATCH_SOURCE;
  patched = replaceOnce(
    patched,
    dispatchSource,
    RUNTIME_DISPATCH_PATCH,
    'continuation dispatcher',
  );
  patched = replaceOnce(
    patched,
    [
      '\tclearContinuationTracking() {',
      '\t\tthis.continuationIntent = undefined;',
      '\t\tthis.continuationDelivery = undefined;',
      '\t\tthis.cancelledContinuationMarkers.clear();',
      '\t\tthis.claimedContinuationMarkers.clear();',
      '\t}',
    ].join('\n'),
    [
      '\tprivate clearContinuationTimer() {',
      '\t\tif (!this.continuationTimer) return;',
      '\t\tclearTimeout(this.continuationTimer);',
      '\t\tthis.continuationTimer = undefined;',
      '\t}',
      '',
      '\tclearContinuationTracking() {',
      '\t\tthis.clearContinuationTimer();',
      '\t\tthis.continuationIntent = undefined;',
      '\t\tthis.continuationDelivery = undefined;',
      '\t\tthis.cancelledContinuationMarkers.clear();',
      '\t\tthis.claimedContinuationMarkers.clear();',
      '\t}',
    ].join('\n'),
    'continuation tracking cancellation',
  );
  patched = replaceOnce(
    patched,
    [
      '\tcancelContinuationWork() {',
      '\t\tif (this.continuationDelivery) {',
      '\t\t\tthis.rememberCancelledContinuationMarker(this.continuationDelivery.marker);',
      '\t\t}',
      '\t\tthis.continuationIntent = undefined;',
      '\t\tthis.continuationDelivery = undefined;',
      '\t}',
    ].join('\n'),
    [
      '\tcancelContinuationWork() {',
      '\t\tthis.clearContinuationTimer();',
      '\t\tif (this.continuationDelivery) {',
      '\t\t\tthis.rememberCancelledContinuationMarker(this.continuationDelivery.marker);',
      '\t\t}',
      '\t\tthis.continuationIntent = undefined;',
      '\t\tthis.continuationDelivery = undefined;',
      '\t}',
    ].join('\n'),
    'continuation work cancellation',
  );
  return patched;
}

// Explicit progress and direct user input reset the stall streak. Extension
// notifications, tool attempts and output fingerprints do not.
const PROGRESS_MARKER = 'CODEFLARE_GOAL_EXPLICIT_PROGRESS';

function patchProgressPersistence(source) {
  if (isCompleteMarkedPatch(source, PROGRESS_MARKER, ['stalledRuns?: number;', 'stalledSince?: number;', 'function validProgressTime(value: unknown)', 'stalledSince: validProgressTime(goal.stalledSince)'], 'Goal progress persistence')) return source;
  let patched = replaceOnce(source, '\twaiting?: GoalWait;', `\twaiting?: GoalWait;
\t// ${PROGRESS_MARKER}: legacy output-repeat counters are not stall history.
\tstalledRuns?: number;
\tstalledSince?: number;`, 'persisted progress fields');
  // Upstream details/settings still expose this counter. It is a projection,
  // never migration evidence or a second authority for stalled history.
  patched = replaceOnce(patched, 'toolFreeRepeatCount: normalizeSafetyCounter(goal.toolFreeRepeatCount),', 'toolFreeRepeatCount: validProgressTime(goal.stalledSince) === undefined ? 0 : normalizeSafetyCounter(goal.stalledRuns),', 'public progress counter projection');
  patched = replaceOnce(patched, '\t\twaiting,', `\t\tstalledSince: validProgressTime(goal.stalledSince),
\t\tstalledRuns: validProgressTime(goal.stalledSince) === undefined ? undefined : normalizeSafetyCounter(goal.stalledRuns),
\t\twaiting,`, 'loaded progress fields');
  return `${patched}\nfunction validProgressTime(value: unknown): number | undefined {
\treturn typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000
\t\t? value : undefined;
}\n`;
}

function patchProgressSafety(source) {
  // Previously prepared safety sources can still carry the retired timestamp.
  let patched = source.replaceAll('\t\tnextAutomaticAt: undefined,\n', '');
  if (!isCompleteMarkedPatch(source, PROGRESS_MARKER, ['stalledRuns: undefined,', 'stalledSince: undefined,'], 'Goal progress safety reset')) {
    patched = replaceOnce(source, '\t\tautomaticModelTurns: 0,', `\t\tautomaticModelTurns: 0,
\t\tstalledRuns: undefined, // ${PROGRESS_MARKER}
\t\tstalledSince: undefined,`, 'explicit resume progress reset');
  }
  // Clear stalled attempts before the owned resume prompt, while retaining
  // upstream's deferred finite automatic-counter reset.
  const queuedReset = `export function queueGoalSafetyReset(goal: ActiveGoal): ActiveGoal {
\t// CODEFLARE_GOAL_IMMEDIATE_STALL_RESET
\treturn {
\t\t...goal,
\t\tstalledRuns: undefined,
\t\tstalledSince: undefined,
\t\ttoolFreeRepeatCount: 0,
\t\tsafetyResetPending: true,
\t};
}`;
  if (isCompleteMarkedPatch(patched, 'CODEFLARE_GOAL_IMMEDIATE_STALL_RESET', [queuedReset], 'Goal queued stall reset')) return patched;
  return replaceOnce(patched, `export function queueGoalSafetyReset(goal: ActiveGoal): ActiveGoal {
\treturn { ...goal, safetyResetPending: true };
}`, queuedReset, 'queued resume progress reset');
}

function patchProgressSettings(source) {
  if (isCompleteMarkedPatch(source, PROGRESS_MARKER, ['automaticTurns: null, noProgressTurns: 5, minIntervalMs: 180000', 'noProgressTurns: 5, minIntervalMs: Math.max(180000, minIntervalMs)'], 'Goal owned progress settings')) return source;
  // A separate paid summary is opt-in, never a side effect of the upgrade.
  if (source.includes('completionSummary:')) source = replaceOnce(source, 'completionSummary: { enabled: true },', 'completionSummary: { enabled: false },', 'summary default');
  let patched = source.replace(/automaticTurns: (?:25|null), noProgressTurns: 3, minIntervalMs: 0/, 'automaticTurns: null, noProgressTurns: 5, minIntervalMs: 180000');
  if (patched === source) throw new Error('progress settings default anchor missing');
  patched = replaceOnce(patched, '\t\tcontinuationLimits: { automaticTurns, noProgressTurns, minIntervalMs },',
    `\t\tcontinuationLimits: { automaticTurns, noProgressTurns: 5, minIntervalMs: Math.max(180000, minIntervalMs) }, // ${PROGRESS_MARKER}`,
    'owned continuation settings');
  return patched;
}

function patchProgressToolPolicy(source) {
  if (isCompleteMarkedPatch(source, PROGRESS_MARKER, ['export const GOAL_PROGRESS_TOOL = "goal_progress";', 'GOAL_TOOL_NAMES = [GOAL_PROGRESS_TOOL,', 'REQUIRED_GOAL_TOOL_NAMES = [GOAL_PROGRESS_TOOL,'], 'Goal progress tool policy')) return source;
  let patched = replaceOnce(source, 'export const GOAL_TOOL_NAMES = [',
    `export const GOAL_PROGRESS_TOOL = "goal_progress"; // ${PROGRESS_MARKER}\nexport const GOAL_TOOL_NAMES = [GOAL_PROGRESS_TOOL, `, 'progress tool activation');
  patched = replaceOnce(patched, 'const REQUIRED_GOAL_TOOL_NAMES = [',
    'const REQUIRED_GOAL_TOOL_NAMES = [GOAL_PROGRESS_TOOL, ', 'progress tool availability');
  return patched;
}

function patchProgressTools(source) {
  if (isCompleteMarkedPatch(source, PROGRESS_MARKER, ['name: "goal_progress",', 'runtime.reportGoalProgress(ctx, params.goal_id, params.state, params.evidence)', 'repeatedTurns !== runtime.eligibleBlockerAttempts(blockedGoal.id)', 'minimum: 5,'], 'Goal progress tools')) return source;
  let patched = replaceOnce(source, '\tpi.registerTool(goalCompleteTool);', `\t// ${PROGRESS_MARKER}
\tpi.registerTool(defineTool({
\t\tname: "goal_progress",${source.includes('exposure: "model-only"') ? '\n\t\texposure: "model-only",' : ''}
\t\tlabel: "Goal Progress",
\t\tdescription: "Report progress for the current owned Goal run with its exact goal_id. Use advanced only with concrete evidence of completed objective work; attempts, polling, failed tools, memory capture and paraphrased waiting are stalled, not advanced. Missing reports count as stalled. This tool does not complete or stop the Goal.",
\t\tparameters: Type.Object({
\t\t\tgoal_id: Type.String({ minLength: 1, maxLength: MAX_GOAL_ID_LENGTH }),
\t\t\tstate: Type.Union([Type.Literal("advanced"), Type.Literal("stalled")]),
\t\t\tevidence: Type.String({ minLength: 1, maxLength: MAX_BLOCKER_EVIDENCE_LENGTH }),
\t\t}),
\t\tasync execute(_toolCallId, params, _signal, _onUpdate, ctx) {
\t\t\tconst rejection = runtime.reportGoalProgress(ctx, params.goal_id, params.state, params.evidence);
\t\t\treturn { content: toolContent(rejection ? "goal_progress rejected: " + rejection + "." : "Goal progress recorded: " + params.state + ".") };
\t\t},
\t}));
\tpi.registerTool(goalCompleteTool);`, 'progress tool registration');
  patched = replaceOnce(patched, 'at least three consecutive Goal turns', 'four completed stalled automatic Goal runs and is still unresolved in the current automatic run after reporting stalled with goal_progress', 'blocker description');
  patched = replaceOnce(patched, '\t\t\tminimum: 3,', '\t\t\tminimum: 5,', 'blocker schema');
  patched = replaceOnce(patched, 'Number of separate turns spent trying to resolve this same blocker.', 'The runtime-verified attempt count: four completed stalled automatic runs plus the current automatic run reported as stalled.', 'blocker attempt guidance');
  patched = replaceOnce(patched, 'if (repeatedTurns < 3) return reject("repeated_turns must be at least 3");',
    `if (repeatedTurns < 5) return reject("repeated_turns must be at least 5");
\t\t\tif (repeatedTurns !== runtime.eligibleBlockerAttempts(blockedGoal.id)) {
\t\t\t\treturn reject("the current run and completed stall history do not support repeated_turns");
\t\t\t}`, 'blocker validation');
  return patched;
}

function patchProgressRuntime(source) {
  const transactionalAbort = source.includes('private afterSettingsCommit(');
  const beginRun = transactionalAbort
    ? '\tbeginAgentRun(\n\t\tgoalId: string | null | undefined,\n\t\torigin: GoalRunOrigin | undefined,\n\t\tusageLimitRetry?: UsageLimitScope,\n\t) {'
    : '\tbeginAgentRun(goalId: string | null | undefined, origin: GoalRunOrigin | undefined) {';
  if (isCompleteMarkedPatch(source, PROGRESS_MARKER, ['private agentRunProgress?: "advanced" | "stalled";', 'progress: this.agentRunProgress,', 'this.agentRunGoalId !== goal.id || !this.ownsWorkflow(goal)', 'goal.stalledRuns ?? 0) < 5', 'resetStallsForUserInput(ctx: StatusContext)', 'eligibleBlockerAttempts(goalId: string)', 'goal.waiting) this.restoreGoalWaitTimer(ctx)', 'beginRecoveryRunIfNeeded(ctx: StatusContext)', 'const recoveryInFlight =', 'return this.enforceNoProgressLimit(ctx, false, retryingGoalId);', 'this.unrelatedCustomRun = false;'], 'Goal progress runtime')) return source;
  let patched = replaceOnce(source, 'import { nextToolFreeRepeatState, resetGoalSafetyEpoch } from "./safety.js";', 'import { resetGoalSafetyEpoch } from "./safety.js";', 'remove output-based progress inference');
  patched = replaceOnce(patched, '\ttoolAttempted: boolean;', '\ttoolAttempted: boolean;\n\tprogress?: "advanced" | "stalled";', 'completed run progress');
  patched = replaceOnce(patched, beginRun, `\tprivate agentRunProgress?: "advanced" | "stalled"; // ${PROGRESS_MARKER}\n\tunrelatedCustomRun = false;\n\n${beginRun}`, 'run progress state');
  patched = replaceOnce(patched, '\t\t\ttoolAttempted: this.agentRunToolAttempted,', '\t\t\ttoolAttempted: this.agentRunToolAttempted,\n\t\t\tprogress: this.agentRunProgress,', 'completed run report');
  patched = replaceOnce(patched, '\tclearAgentRun() {', '\tclearAgentRun() {\n\t\tthis.agentRunProgress = undefined;', 'clear run report');
  patched = replaceOnce(patched, '\t\tthis.agentRunGoalId = goalId;', '\t\tthis.agentRunProgress = undefined;\n\t\tthis.agentRunGoalId = goalId;', 'begin run report');
  patched = replaceOnce(patched, '\tclearSettledSafetyTracking() {', '\tclearSettledSafetyTracking() {\n\t\tthis.unrelatedCustomRun = false;', 'clear custom trigger ownership after settled');
  patched = replaceOnce(patched, '\tbeginRecoveryRunIfNeeded() {', '\tbeginRecoveryRunIfNeeded(ctx: StatusContext) {', 'recovery pacing context');
  patched = replaceOnce(patched, '\t\tthis.beginAgentRun(recovery.goalId, recovery.automaticOwner ? "automatic" : "manual");', `\t\tif (recovery.automaticOwner && this.activeGoal.status === "active" && this.ownsWorkflow(this.activeGoal)) {
\t\t\tif (this.enforceNoProgressLimit(ctx, true)) return;
\t\t\t// A native retry starts while Pi is busy. Use the existing idle timer
\t\t\t// after settlement before spending another automatic attempt.
\t\t\tthis.clearGoalRecoveryForGoal(recovery.goalId);
\t\t\tthis.requestContinuation(this.activeGoal${transactionalAbort ? ', recovery.usageLimitScope' : ''});
\t\t\tabortCurrentTurn(ctx);
\t\t\treturn;
\t\t}
\t\tthis.beginAgentRun(recovery.goalId, recovery.automaticOwner ? "automatic" : "manual"${transactionalAbort ? ', recovery.usageLimitScope' : ''});`, 'paced automatic recovery');
  if (source.includes('private directResponseGoalId?')) {
    patched = replaceOnce(patched, `\t\tconst reset = resetGoalSafetyEpoch(goal);
\t\tthis.activeGoal = reset;
\t\tthis.directResponseGoalId = goal.id;
\t\tthis.reclassifyAgentRunAsManual();
\t\tthis.persistGoal(reset);
\t\tif (this.activeGoal !== reset || !this.ownsWorkflow(reset)) return false;
\t\tthis.updateStatus(ctx, reset);`, `\t\tif (!this.ownsWorkflow(goal)) return false;
\t\tthis.directResponseGoalId = goal.id;
\t\tthis.reclassifyAgentRunAsManual();`, 'retain finite budget on input');
  }
  const progressMethod = patched.match(/\trecordAutomaticRunProgress\([\s\S]*?\n\t\}/g);
  if (progressMethod?.length !== 1) throw new Error('automatic progress method drift');
  patched = replaceOnce(patched, progressMethod[0], `\teligibleBlockerAttempts(goalId: string) {
\t\tconst goal = this.activeGoal;
\t\tif (goal?.id !== goalId || !this.ownsWorkflow(goal) || this.agentRunGoalId !== goalId ||
\t\t\tthis.agentRunOrigin !== "automatic" || this.agentRunProgress !== "stalled" ||
\t\t\tgoal.waiting || goal.stalledRuns !== 4) return undefined;
\t\treturn goal.stalledRuns + 1;
\t}

\tresetStallsForUserInput(ctx: StatusContext) {
\t\tconst goal = this.activeGoal;
\t\tif (goal?.status !== "active" || !this.ownsWorkflow(goal)) return;
\t\tgoal.stalledRuns = undefined;
\t\tgoal.stalledSince = undefined;
\t\tgoal.toolFreeRepeatCount = 0;
\t\tthis.persistGoal(goal);
\t\tif (this.activeGoal === goal) this.updateStatus(ctx, goal);
\t}

\treportGoalProgress(ctx: StatusContext, goalId: unknown, state: unknown, evidence: unknown) {
\t\tconst goal = this.activeGoal;
\t\tif (!goal || goal.status !== "active") return "no active goal";
\t\tif (typeof goalId !== "string" || goalId !== goal.id) return "goal_id does not match the active goal";
\t\tif (this.agentRunGoalId !== goal.id || !this.ownsWorkflow(goal)) return "current run does not own the active Goal workflow";
\t\tif (state !== "advanced" && state !== "stalled") return "state must be advanced or stalled";
\t\tif (typeof evidence !== "string" || !evidence.trim() || evidence.length > 4000) return "evidence must contain 1 to 4000 characters";
\t\tif (this.enforceNoProgressLimit(ctx, true)) return "stalled automatic run limit reached";
\t\tif (state === "advanced") {
\t\t\tthis.agentRunProgress = "advanced";
\t\t\tgoal.stalledRuns = undefined;
\t\t\tgoal.stalledSince = undefined;
\t\t\tgoal.toolFreeRepeatCount = 0;
\t\t\tgoal.lastToolFreeOutputFingerprint = undefined;
\t\t} else {
\t\t\tif (this.agentRunProgress !== "advanced") this.agentRunProgress = "stalled";
\t\t\tgoal.stalledSince ??= Date.now();
\t\t}
\t\tthis.persistGoal(goal);
\t\treturn undefined;
\t}

\trecordAutomaticRunProgress(ctx: StatusContext, goalId: string, progress: "advanced" | "stalled" | undefined, automatic: boolean, retryingGoalId?: string) {
\t\tconst goal = this.activeGoal;
\t\tif (goal?.id !== goalId || goal.status !== "active" || !this.ownsWorkflow(goal)) return false;
\t\tif (progress !== "advanced") {
\t\t\tgoal.stalledSince ??= Date.now();
\t\t\tif (automatic) goal.stalledRuns = Math.min(Number.MAX_SAFE_INTEGER, (goal.stalledRuns ?? 0) + 1);
\t\t}
\t\tgoal.toolFreeRepeatCount = goal.stalledRuns ?? 0;
\t\tthis.persistGoal(goal);
${transactionalAbort ? '\t\tif (this.activeGoal !== goal || !this.ownsWorkflow(goal)) return true;\n' : ''}\t\tthis.updateStatus(ctx, goal);
\t\tif (goal.waiting) this.restoreGoalWaitTimer(ctx);
\t\treturn this.enforceNoProgressLimit(ctx, false, retryingGoalId);
\t}`, 'explicit automatic progress');
  const enforceMethod = patched.match(/\tenforceNoProgressLimit\([\s\S]*?\n\t\}/g);
  if (enforceMethod?.length !== 1) throw new Error('no-progress enforcement method drift');
  patched = replaceOnce(patched, enforceMethod[0], `\tenforceNoProgressLimit(ctx: StatusContext, abortTurn = false, retryingGoalId?: string) {
\t\tconst goal = this.activeGoal;
\t\tif (goal?.status !== "active" || !this.ownsWorkflow(goal)) return false;
\t\tif ((goal.stalledRuns ?? 0) < 5) return false;
\t\tconst reason = "Goal blocked after five stalled automatic runs";
\t\t// Pi remains busy after agent_end clears the run ID. Use the completed
\t\t// run's ID before native recovery is recorded, or recovery ownership in backoff.
\t\tconst recoveryInFlight = this.agentRunGoalId === undefined && ctx.isIdle?.() === false &&
\t\t\t(retryingGoalId === goal.id ||
\t\t\t\t(this.goalRecovery?.goalId === goal.id${transactionalAbort ? ' && this.goalRecovery.kind !== "provider_error"' : ''}));
\t\tconst ownsInFlightRun = () => !this.unrelatedCustomRun && (this.agentRunGoalId === goal.id ||
\t\t\t(recoveryInFlight && this.agentRunGoalId === undefined && ctx.isIdle?.() === false));
\t\tconst abortOwnedRun = (abortTurn || retryingGoalId === goal.id) && ownsInFlightRun();
\t\tconst preserveUnownedRun = ctx.isIdle?.() === false &&
\t\t\t(this.unrelatedCustomRun || (this.agentRunGoalId == null && !recoveryInFlight));
\t\tconst stopped = this.stopActiveGoal(ctx, { kind: "${transactionalAbort ? 'recovery_ended' : 'retry_exhausted'}", expectedGoalId: goal.id, ${transactionalAbort ? 'status: "blocked", ' : ''}reason });
\t\tif (!stopped) return false;
\t\t// Do not let the stopped-Goal guard abort an unrelated run at its next tool call.
\t\tif (preserveUnownedRun && this.activeGoal === stopped) this.clearStaleGoalToolCallBlock();
\t\tif (abortOwnedRun) {
\t\t\tconst abort = () => {
\t\t\t\tif (this.activeGoal === stopped && ownsInFlightRun()) abortCurrentTurn(ctx);
\t\t\t};
\t\t\t${transactionalAbort ? 'this.afterSettingsCommit(ctx, goal.id, abort);' : 'abort();'}
\t\t}
\t\t${transactionalAbort ? 'this.afterSettingsCommit(ctx, goal.id, () => notifyTerminal(ctx.ui, reason, "warning"));' : 'notifyTerminal(ctx.ui, reason, "warning");'}
\t\treturn true;
\t}`, 'owned stall enforcement');
  // Native settings rollback also restores wait timers. It must not start a
  // fresh dispatch (and enforce limits again) inside that failed transaction.
  const restoreContinuation = transactionalAbort
    ? `\t\t\t\tthis.afterSettingsCommit(ctx, goal.id, () => {
\t\t\t\t\tconst currentGoal = this.activeGoal;
\t\t\t\t\tif (!this.ownsWorkflow(currentGoal) || currentGoal?.status !== "active" || currentGoal.waiting || this.hasContinuationWorkForGoal(currentGoal.id)) return;
\t\t\t\t\tthis.requestContinuation(currentGoal);
\t\t\t\t\tthis.dispatchContinuationIfSettled(ctx);
\t\t\t\t});`
    : '\t\t\t\tthis.requestContinuation(goal);\n\t\t\t\tthis.dispatchContinuationIfSettled(ctx);';
  // Session restoration also invokes this method even for a non-waiting goal.
  patched = replaceOnce(patched, '\t\tif (!goal || resumeAt === undefined) return false;', `\t\tif (!goal || resumeAt === undefined) {
\t\t\tif (goal?.status === "active" && !goal.waiting && !this.hasContinuationWorkForGoal(goal.id)) {
${restoreContinuation}
\t\t\t}
\t\t\treturn false;
\t\t}`, 'restored continuation');
  return patched;
}

function patchProgressLifecycle(source) {
  const nativeTickets = source.includes('new ContinuationGuard(runtime)');
  const usageRecovery = nativeTickets || source.includes('const continuationGoalId = continuation?.goalId;');
  if (isCompleteMarkedPatch(source, PROGRESS_MARKER, ['if (run.goalId === undefined) return;', 'runtime.recordAutomaticRunProgress(ctx, goalId, run.progress, run.origin === "automatic", retryingGoalId)', 'if (runtime.enforceNoProgressLimit(ctx, true)) return;', 'runtime.beginRecoveryRunIfNeeded(_ctx);', 'runtime.resetStallsForUserInput(ctx);', 'runtime.unrelatedCustomRun = event.messageType === "custom"', 'runtime.unrelatedCustomRun = false;'], 'Goal progress lifecycle')) return source;
  let patched = replaceOnce(source, 'import { hasAssistantToolCall } from "./safety.js";\n', '', 'remove attempted-tool progress inference');
  patched = replaceOnce(patched, '\t\tconst run = runtime.finishAgentRun();', `\t\tconst run = runtime.finishAgentRun(); // ${PROGRESS_MARKER}
\t\tif (run.goalId === undefined) return;`, 'completed owned run fence');
  // Direct input clears only the stall streak, not the explicit automatic-turn budget.
  const goalCommandGuard = patched.match(/^\t\tif \(\/\^\\\/goal.*return;$/m)?.[0];
  if (!goalCommandGuard) throw new Error('Goal input boundary drift');
  patched = replaceOnce(patched, goalCommandGuard, `${goalCommandGuard}
\t\tif (event.source === "interactive" || event.source === "rpc") runtime.resetStallsForUserInput(ctx);`, 'direct user input stall reset');
  if (!nativeTickets) patched = replaceOnce(patched, '\t\tif (resetSafetyEpoch && activeGoalId) runtime.resetActiveSafetyEpoch(ctx);', '\t\t// A non-Goal notification never resets stalled progress.', 'notification safety reset removal');
  if (nativeTickets) {
    // Keep the native direct-response exemption and reclassification without
    // resetting the finite budget. Queued input uses the same native method.
    patched = replaceOnce(patched, '\t\tif (event.messageType === "custom") {', `\t\truntime.unrelatedCustomRun = event.messageType === "custom" &&
\t\t\tevent.message.customType !== GOAL_CONTRACT_MESSAGE_TYPE && !runtime.isActiveBudgetWrapUpMessage(event.message);
\t\tif (event.messageType === "custom") {`, 'native custom trigger ownership');
  } else {
    patched = replaceOnce(patched, '\t\truntime.resetActiveSafetyEpoch(ctx);', '', 'retain the automatic-turn budget on input');
    patched = replaceOnce(patched, '\t\tif (!sessionActive || event.messageType === "custom") return;', `\t\tif (!sessionActive) return;
\t\t// Track the Pi run, not message_start notifications injected into other runs.
\t\t// This classification survives agent_end and Pi's native retries.
\t\truntime.unrelatedCustomRun = event.messageType === "custom" &&
\t\t\tevent.message.customType !== GOAL_CONTRACT_MESSAGE_TYPE && !runtime.isActiveBudgetWrapUpMessage(event.message);
\t\tif (event.messageType === "custom") return;`, 'custom trigger stall ownership');
  }
  patched = replaceOnce(patched, '\t\truntime.beginAgentRun(ownedPrompt.goalId, "manual");',
    '\t\truntime.unrelatedCustomRun = false;\n\t\truntime.beginAgentRun(ownedPrompt.goalId, "manual");', 'validated follow-up ownership');
  const legacyProgress = patched.match(/\t\tif \(\n\t\t\trun.origin === "automatic" &&\n\t\t\truntime.recordAutomaticRunProgress\([\s\S]*?\n\t\t\}/g);
  if (legacyProgress?.length !== 1) throw new Error('lifecycle progress classification drift');
  patched = replaceOnce(patched, legacyProgress[0], '', 'remove tool/text progress inference');
  // 0.58.4 dropped only the comment from the reservation block.
  const reservationComment = `\t\t\t// Reserve before either progress or final-state publication: a reentrant
\t\t\t// goal_wait invalidates old work, while a later length response is fresh.
`;
  const lengthReservation = `\t\tif (finalAssistant?.stopReason === "length") {
${source.includes(reservationComment) ? reservationComment : ''}\t\t\truntime.pendingLengthRecovery = {
\t\t\t\tgoalId,
\t\t\t\tkind: "compaction_retry",
\t\t\t\tautomaticOwner: run.origin === "automatic",
\t\t\t};
\t\t}`;
  if (usageRecovery) patched = replaceOnce(patched, lengthReservation, '', 'move length recovery reservation');
  patched = replaceOnce(patched, '\t\tif (finalAssistant?.stopReason === "error") {', `\t\tif (runtime.limitActiveGoalForBudget(ctx, false)) return;
${usageRecovery ? '\t\tif (finalAssistant?.stopReason !== "error") runtime.clearGoalRecoveryForGoal(goalId);\n' + lengthReservation + '\n' : ''}\t\tconst retryingGoalId = finalAssistant?.stopReason === "error" && isRetryableGoalInterruption(finalAssistant)
\t\t\t? run.goalId : undefined;
\t\tif (runtime.recordAutomaticRunProgress(ctx, goalId, run.progress, run.origin === "automatic", retryingGoalId)) return;
${usageRecovery ? '\t\tif (runtime.activeGoal?.id !== goalId || !runtime.ownsWorkflow(runtime.activeGoal)) return;\n' : ''}
\t\tif (finalAssistant?.stopReason === "error") {`, 'completed run accounting');
  patched = replaceOnce(patched, '\t\truntime.clearGoalRecoveryForGoal(goalId);\n\n\t\tif (runtime.limitActiveGoalForBudget(ctx, false)) return;', usageRecovery ? '' : '\t\truntime.clearGoalRecoveryForGoal(goalId);', 'preserve budget precedence');
  // An exact owned resume prompt commits its promised safety reset first;
  // stale/unowned prompts still pass through the existing rejection gates.
  patched = replaceOnce(patched, '\t\treturn goalContractBoundaryResult(ctx, runtime.activeGoal);', '\t\tif (runtime.enforceNoProgressLimit(ctx, true)) return;\n\t\treturn goalContractBoundaryResult(ctx, runtime.activeGoal);', 'pre-provider stall-limit fence');
  patched = replaceOnce(patched, '\t\truntime.beginRecoveryRunIfNeeded();', '\t\truntime.beginRecoveryRunIfNeeded(_ctx);', 'recovery pacing lifecycle context');
  for (const callback of ['pi.on("context", (event, ctx) => {', 'pi.on("tool_call", (event, ctx) => {', 'pi.on("tool_execution_end", (_event, ctx) => {']) {
    const anchor = `\t${callback}\n${source.includes('let sessionActive = true;') ? '\t\tif (!sessionActive) return;\n' : ''}`;
    patched = replaceOnce(patched, anchor, `${anchor}\t\tif (runtime.enforceNoProgressLimit(ctx, true)) return;\n`, 'active execution stall-limit fence');
  }
  return patched;
}

function patchProgressPrompts(source) {
  if (isCompleteMarkedPatch(source, PROGRESS_MARKER, ['Report goal_progress with this exact goal_id:', 'advanced requires concrete evidence of completed objective work', 'Five consecutive stalled automatic runs (at least three minutes apart)'], 'Goal progress prompt')) return source;
  let patched = replaceOnce(source, '\t\t"- If progress needs user input or an external event, state the required action and stop the turn.",',
    `\t\t"- Report goal_progress with this exact goal_id: advanced requires concrete evidence of completed objective work; otherwise report stalled. Polling, tool attempts and memory capture are not progress.",
\t\t"- Missing reports count as stalled. Five consecutive stalled automatic runs (at least three minutes apart) set status BLOCKED. Elapsed time alone never blocks Goal. Productive work has no default automatic limit.", // ${PROGRESS_MARKER}
\t\t"- If progress needs user input or an external event, state the required action and stop the turn.",`, 'explicit progress prompt');
  patched = replaceOnce(patched, 'This goal_id is only the goal_complete tool stale-turn guard', "This goal_id is the Goal tools' stale-turn guard", 'Goal tool identity guard');
  return patched;
}

export function patchPiGoalStatusSource(source) {
  const compactFormatter = [
    `// ${STATUS_PATCH_MARKER}`,
    'function formatStatus(goal: ActiveGoal | undefined, _automaticTurnLimit?: number | null) {',
    '\tif (!goal) return undefined;',
    '\tif (goal.status === "complete") return "goal - complete";',
    '\tif (goal.waiting) return "goal - waiting";',
    '\tif (goal.status === "active") {',
    '\t\treturn `goal - active ${formatDuration(goal.timeUsedSeconds).replace(/([hm])(?=\\d)/g, "$1 ")}`;',
    '\t}',
    '\treturn `goal - ${goal.status.replaceAll("_", " ")}`;',
    '}',
  ].join('\n');
  if (isCompleteMarkedPatch(source, STATUS_PATCH_MARKER, [compactFormatter], 'Goal status formatter')) return source;
  const formatters = [...source.matchAll(/function formatStatus\([\s\S]*?\n\}/g)];
  // Reviewed formatter bytes from the existing immutable fixtures, after the
  // directory patch's indentation normalization.
  const reviewed = [
    '88e0177205e0ebd42e568eda1087af197d025231aff662741243a222be0a27ba',
    '9b91ae43f8ffd7cb79d6e2a1ce740766424c720560e49f136c5b87d86740e74b',
    '3dbaaefd124ef663f783f6dd118c07b4bcfa54e10d865300530faf0ad5ce47e3',
    '9da50270f7b7d2a8045bf72e07072da1fef439f07bf57a71c514676a9546bd82',
  ];
  if (formatters.length !== 1 || !reviewed.includes(createHash('sha256').update(formatters[0][0]).digest('hex'))) {
    throw new Error('Goal status formatter source layout is not reviewed');
  }
  return replaceOnce(source, formatters[0][0], compactFormatter, 'Goal status formatter');
}

const REMINDER_TYPE = 'codeflare-goal-reminder';
const OWNED_PROMPT_TYPE = 'codeflare-goal-prompt';

function patchHiddenReminderRuntime(source) {
  const delivery = `this.pi.sendMessage({ customType: "${REMINDER_TYPE}", content: intent.prompt, display: false }, { triggerTurn: true, deliverAs: "followUp" });`;
  const previousNotice = `if (ctx.mode === "rpc" && process.env.CODEFLARE_PI_WEB_DAEMON === "1") {
\t\t\t\ttry { ctx.ui.notify("Goal reminder fired", "info"); } catch { /* UI delivery must not retry the Goal. */ }
\t\t\t}`;
  const notice = `try { ctx.ui.notify("Goal reminder fired", "info"); } catch { /* UI delivery must not retry the Goal. */ }`;
  if (source.includes('export const CONTINUATION_MESSAGE =')) {
    if (source.includes(notice)) return source;
    const renamed = replaceOnce(source, 'export const CONTINUATION_MESSAGE = "pi-goal-continuation";',
      `export const CONTINUATION_MESSAGE = "${REMINDER_TYPE}";`, 'native reminder type');
    const sent = '\t\t\t\t{ triggerTurn: true, deliverAs: "followUp" },\n\t\t\t);';
    return replaceOnce(renamed, sent, `${sent}\n\t\t\t${notice}`, 'native reminder notice');
  }
  if (source.includes(`${delivery}\n\t\t\t${notice}`)) return source;
  const previous = `${delivery}\n\t\t\t${previousNotice}`;
  if (source.includes(previous)) return replaceOnce(source, previous, `${delivery}\n\t\t\t${notice}`, 'upgrade Vibe-only Goal notice');
  const hidden = source.includes(delivery) ? source : replaceOnce(source,
    'this.pi.sendUserMessage(intent.prompt, { deliverAs: "followUp" });', delivery, 'hidden automatic Goal reminder');
  return replaceOnce(hidden, delivery, `${delivery}\n\t\t\t${notice}`, 'automatic Goal reminder notice');
}

function patchHiddenOwnedPromptRuntime(source) {
  const mode = source.includes('deliverAs: "steer" | "followUp"') ? 'deliverAs' : 'deliverAs: "followUp"';
  const delivery = `await pi.sendMessage({ customType: "${OWNED_PROMPT_TYPE}", content: prompt, display: false }, { triggerTurn: true, ${mode} });`;
  const matcher = `canClaimHiddenGoalPrompt(ctx: StatusContext, prompt: unknown) {
\t\tif (typeof prompt !== "string" || ctx.sessionManager !== this.workflowSession) return false;
\t\tconst marker = extractGoalPromptMarker(prompt);
\t\tconst pending = marker && this.pendingGoalPromptMarkers.get(marker);
\t\treturn !!pending && pending.prompt === prompt &&
\t\t\tpending.goalId === this.activeGoal?.id && this.ownsWorkflow();
\t}`;
  if (source.includes(delivery) && source.includes(matcher)) return source;
  let patched = replaceOnce(source, `await pi.sendUserMessage(prompt, { ${mode} });`, delivery, 'hidden owned Goal prompt');
  patched = replaceOnce(patched, '\tconsumeOwnedGoalPrompt(prompt: string) {',
    `\t${matcher}\n\n\tconsumeOwnedGoalPrompt(prompt: string) {`, 'validate current hidden Goal prompt');
  return patched;
}

function patchHiddenReminderLifecycle(source) {
  if (source.includes('new ContinuationGuard(runtime)')) return patchNativeTicketLifecycle(source);
  const marker = 'CODEFLARE_GOAL_HIDDEN_REMINDER';
  if (isCompleteMarkedPatch(source, marker, [REMINDER_TYPE, 'event.message.content !== delivery.prompt', 'message.content === claimedReminder'], 'hidden Goal reminder')) return source;
  let patched = replaceOnce(source, '\tpi.on("message_start", (event, ctx) => {', `\tlet claimedReminder: string | undefined; // ${marker}
\tpi.on("message_start", (event, ctx) => {`, 'Goal reminder state');
  patched = replaceOnce(patched, '\t\tif (message.role === "custom") {\n\t\t\tif (Reflect.get(message, "customType") === GOAL_CONTRACT_MESSAGE_TYPE) return;',
    `\t\tif (message.role === "custom") {
\t\t\tif (Reflect.get(message, "customType") === "${REMINDER_TYPE}") return;
\t\t\tif (Reflect.get(message, "customType") === GOAL_CONTRACT_MESSAGE_TYPE) return;`, 'keep reminders out of foreign follow-up accounting');
  patched = replaceOnce(patched, 'event.messages.filter((message) => runtime.keepBudgetWrapUpMessage(message))',
    `event.messages.filter((message) => runtime.keepBudgetWrapUpMessage(message) &&
\t\t\t(message.role !== "custom" || message.customType !== "${REMINDER_TYPE}" || message.content === claimedReminder))`, 'only current owned reminder enters model context');
  const start = patched.indexOf('\tpi.on("before_agent_start",');
  const end = patched.indexOf('\tpi.on("agent_start",', start);
  if (start < 0 || end < 0) throw new Error('Goal reminder lifecycle boundary drift');
  const boundary = patched.slice(start, end);
  const normalized = replaceOnce(boundary.replaceAll('event.prompt', 'prompt'),
    '\t\tif (event.messageType === "custom") return;', `\t\tclaimedReminder = undefined;
\t\tlet prompt: string;
\t\tif (event.messageType === "custom") {
\t\t\tif (event.message.customType !== "${REMINDER_TYPE}") return;
\t\t\tconst delivery = runtime.continuationDelivery;
\t\t\tconst goal = runtime.activeGoal;
\t\t\tif (!delivery || event.message.content !== delivery.prompt ||
\t\t\t\tgoal?.id !== delivery.goalId || goal.status !== "active" || !runtime.ownsWorkflow(goal)) {
\t\t\t\tabortCurrentTurn(ctx);
\t\t\t\treturn;
\t\t\t}
\t\t\tclaimedReminder = delivery.prompt;
\t\t\truntime.unrelatedCustomRun = false;
\t\t\tprompt = delivery.prompt;
\t\t} else {
\t\t\tprompt = event.prompt;
\t\t}`, 'claim only the current hidden Goal delivery');
  return patched.slice(0, start) + normalized + patched.slice(end);
}

// 0.58 checks full ticket identity at before_agent_start, message_start and
// context. Retain all three checks, but reject stale deliveries before Pi
// starts inference and exclude previous turns' tickets from model context.
function patchNativeTicketLifecycle(source) {
  const marker = 'CODEFLARE_GOAL_NATIVE_TICKET';
  if (isCompleteMarkedPatch(source, marker, ['claimedReminder = delivery;', 'continuation.admit(event, ctx);'], 'native ticket')) return source;
  let patched = replaceOnce(source, '\tconst continuation = new ContinuationGuard(runtime);',
    `\tconst continuation = new ContinuationGuard(runtime);
\tlet claimedReminder: ReturnType<typeof continuation.delivery>; // ${marker}`, 'native reminder state');
  patched = replaceOnce(patched, '\t\t\tif (continuation.delivery(event.message, ctx)) return goalContractBoundaryResult(ctx, runtime.activeGoal);',
    `\t\t\tif (event.message.customType === CONTINUATION_MESSAGE) {
\t\t\t\tconst delivery = continuation.delivery(event.message, ctx);
\t\t\t\tif (!delivery) { abortCurrentTurn(ctx); return; }
\t\t\t\tclaimedReminder = delivery;
\t\t\t\truntime.unrelatedCustomRun = false;
\t\t\t\treturn goalContractBoundaryResult(ctx, runtime.activeGoal);
\t\t\t}`, 'early native reminder admission');
  patched = replaceOnce(patched, '\t\t\t\tcontinuation.start(message, ctx);', `\t\t\t\tclaimedReminder = continuation.delivery(message, ctx);
\t\t\t\tif (claimedReminder) runtime.unrelatedCustomRun = false;
\t\t\t\tcontinuation.start(message, ctx);`, 'queued native reminder ownership');
  patched = replaceOnce(patched, '\t\tconst rejected = continuation.rejectedIndexes(event.messages, ctx);',
    `\t\tconst rejected = continuation.rejectedIndexes(event.messages, ctx);
\t\tconst keepReminder = (message: (typeof event.messages)[number]) => {
\t\t\tif (message.role !== "custom" || message.customType !== CONTINUATION_MESSAGE) return true;
\t\t\tconst ticket = claimedReminder;
\t\t\tconst details = message.details as Partial<NonNullable<typeof ticket>> | undefined;
\t\t\treturn ticket && message.display === false && message.content === ticket.prompt &&
\t\t\t\tdetails?.marker === ticket.marker && details.goalId === ticket.goalId &&
\t\t\t\tdetails.iteration === ticket.iteration && runtime.ownsContinuation(ctx, ticket);
\t\t};`, 'current native reminder context');
  return replaceOnce(patched, 'report.keepMessage(message) && runtime.keepBudgetWrapUpMessage(message),',
    'report.keepMessage(message) && runtime.keepBudgetWrapUpMessage(message) && keepReminder(message),', 'native reminder filter');
}

function patchHiddenOwnedPromptLifecycle(source) {
  const marker = 'CODEFLARE_GOAL_HIDDEN_PROMPT';
  if (isCompleteMarkedPatch(source, marker, [OWNED_PROMPT_TYPE, 'runtime.canClaimHiddenGoalPrompt(ctx,',
    'message.content === claimedGoalPrompt.prompt'], 'hidden owned Goal prompt')) return source;
  let patched = replaceOnce(source, '\tlet sessionActive = true;', `\tlet sessionActive = true;
\tlet claimedGoalPrompt: { prompt: string; goalId: string } | undefined; // ${marker}`, 'hidden Goal prompt state');
  patched = replaceOnce(patched, '\t\tsessionActive = false;', '\t\tsessionActive = false;\n\t\tclaimedGoalPrompt = undefined;', 'clear hidden Goal prompt on shutdown');
  // Pi may deliver a queued follow-up inside an existing run, without another
  // before_agent_start. Route it through the existing owned message boundary.
  const nativeTickets = source.includes('new ContinuationGuard(runtime)');
  const customMessage = '\t\tif (message.role === "custom") {\n\t\t\tif (Reflect.get(message, "customType") === "' + REMINDER_TYPE + '") return;';
  const customBoundary = nativeTickets ? '\t\tif (message.role === "custom") {' : customMessage;
  patched = replaceOnce(patched, customBoundary, `\t\tconst hiddenGoalPrompt = message.role === "custom" && Reflect.get(message, "customType") === "${OWNED_PROMPT_TYPE}";
\t\tif (hiddenGoalPrompt && !runtime.canClaimHiddenGoalPrompt(ctx, message.content)) return;
\t\tif (message.role === "custom" && !hiddenGoalPrompt) {${nativeTickets ? '' : `\n\t\t\tif (Reflect.get(message, "customType") === "${REMINDER_TYPE}") return;`}`, 'recognize queued hidden Goal prompt');
  patched = replaceOnce(patched, '\t\tif (message.role !== "user") return;', '\t\tif (message.role !== "user" && !hiddenGoalPrompt) return;', 'read queued Goal context');
  if (!nativeTickets) patched = replaceOnce(patched, 'const queuedNonGoalInput = runtime.consumeQueuedNonGoalInput(prompt, !ownedPromptBoundary);',
    'const queuedNonGoalInput = hiddenGoalPrompt ? undefined : runtime.consumeQueuedNonGoalInput(prompt, !ownedPromptBoundary);', 'preserve queued ordinary input');
  patched = replaceOnce(patched, '\t\truntime.beginAgentRun(ownedPrompt.goalId, "manual");',
    '\t\tif (hiddenGoalPrompt) claimedGoalPrompt = { prompt, goalId: ownedPrompt.goalId };\n\t\truntime.beginAgentRun(ownedPrompt.goalId, "manual");', 'claim queued Goal prompt');
  if (nativeTickets) {
    patched = replaceOnce(patched, 'keepReminder(message),', `keepReminder(message) &&
\t\t\t\t(message.role !== "custom" || message.customType !== "${OWNED_PROMPT_TYPE}" ||
\t\t\t\t\t(claimedGoalPrompt && message.content === claimedGoalPrompt.prompt &&
\t\t\t\t\t\truntime.activeGoal?.id === claimedGoalPrompt.goalId && runtime.ownsWorkflow())),`, 'current native prompt context');
    const start = patched.indexOf('\tpi.on("before_agent_start",');
    const end = patched.indexOf('\tpi.on("agent_start",', start);
    if (start < 0 || end < 0) throw new Error('Goal native prompt boundary drift');
    let boundary = replaceOnce(patched.slice(start, end).replaceAll('event.prompt', 'prompt'),
      '\t\tif (event.messageType === "custom") {', `\t\tclaimedReminder = undefined;
\t\tclaimedGoalPrompt = undefined;
\t\tlet prompt: string;
\t\tconst hiddenGoalPrompt = event.messageType === "custom" && event.message.customType === "${OWNED_PROMPT_TYPE}";
\t\tif (hiddenGoalPrompt) {
\t\t\tif (typeof event.message.content !== "string" || !runtime.canClaimHiddenGoalPrompt(ctx, event.message.content)) {
\t\t\t\tabortCurrentTurn(ctx);
\t\t\t\treturn;
\t\t\t}
\t\t\tprompt = event.message.content;
\t\t\truntime.unrelatedCustomRun = false;
\t\t} else if (event.messageType === "custom") {`, 'native prompt claim');
    boundary = replaceOnce(boundary, '\t\t}\n\t\truntime.pendingLengthRecovery = undefined;',
      '\t\t} else { prompt = event.prompt; }\n\t\truntime.pendingLengthRecovery = undefined;', 'ordinary prompt');
    boundary = replaceOnce(boundary, 'const ownedPromptGoalId = goalPrompt?.goalId;', `const ownedPromptGoalId = goalPrompt?.goalId;
\t\tif (hiddenGoalPrompt && ownedPromptGoalId) claimedGoalPrompt = { prompt, goalId: ownedPromptGoalId };`, 'retain native prompt');
    boundary = replaceOnce(boundary, 'if (!activeBudgetWrapUp) beginQueuedInput', 'if (!hiddenGoalPrompt && !activeBudgetWrapUp) beginQueuedInput', 'preserve ordinary input');
    return patched.slice(0, start) + boundary + patched.slice(end);
  }
  patched = replaceOnce(patched, 'message.content === claimedReminder))', `message.content === claimedReminder) &&
\t\t\t(message.role !== "custom" || message.customType !== "${OWNED_PROMPT_TYPE}" ||
\t\t\t\t(claimedGoalPrompt && message.content === claimedGoalPrompt.prompt &&
\t\t\t\t\truntime.activeGoal?.id === claimedGoalPrompt.goalId && runtime.ownsWorkflow())))`, 'retain only the currently owned hidden Goal prompt');
  patched = replaceOnce(patched, '\t\tclaimedReminder = undefined;\n\t\tlet prompt: string;', `\t\tclaimedReminder = undefined;
\t\tclaimedGoalPrompt = undefined;
\t\tconst hiddenGoalPrompt = event.messageType === "custom" && event.message.customType === "${OWNED_PROMPT_TYPE}";
\t\tlet prompt: string;`, 'reset claim at the next turn boundary');
  patched = replaceOnce(patched, '\t\tif (event.messageType === "custom") {\n\t\t\tif (event.message.customType !==', `\t\tif (hiddenGoalPrompt) {
\t\t\tif (typeof event.message.content !== "string" || !runtime.canClaimHiddenGoalPrompt(ctx, event.message.content)) {
\t\t\t\tabortCurrentTurn(ctx);
\t\t\t\treturn;
\t\t\t}
\t\t\tprompt = event.message.content;
\t\t\truntime.unrelatedCustomRun = false;
\t\t} else if (event.messageType === "custom") {
\t\t\tif (event.message.customType !==`, 'claim only exact current Goal prompts before running');
  patched = replaceOnce(patched, '\t\tconst goalPromptGoalId = goalPrompt?.goalId;', `\t\tconst goalPromptGoalId = goalPrompt?.goalId;
\t\tif (hiddenGoalPrompt && goalPromptGoalId) claimedGoalPrompt = { prompt, goalId: goalPromptGoalId };`, 'retain Goal prompt for the owned turn and its retries');
  patched = replaceOnce(patched, '\t\tconst queuedNonGoalInput = activeBudgetWrapUp', '\t\tconst queuedNonGoalInput = hiddenGoalPrompt || activeBudgetWrapUp', 'do not consume ordinary input for a hidden Goal prompt');
  return patched;
}

function patchGoalBlockedAttention(source, kind) {
  const event = 'pi.events.emit("codeflare:goal:stalled-blocked", undefined);';
  if (source.includes(event)) return source;
  if (kind === 'tools') {
    const anchor = '\t\t\tif (!stoppedGoal) return reject("active goal changed before blocker transition");';
    return replaceOnce(source, anchor, `${anchor}\n\t\t\t${event}`, 'reported fifth-stall attention');
  }
  const transactional = source.includes('private afterSettingsCommit(');
  const anchor = transactional
    ? 'this.afterSettingsCommit(ctx, goal.id, () => notifyTerminal(ctx.ui, reason, "warning"));'
    : 'notifyTerminal(ctx.ui, reason, "warning");';
  const start = source.indexOf('const reason = "Goal blocked after five stalled automatic runs";');
  const end = source.indexOf('\n\t}', start);
  if (start < 0 || end < 0) throw new Error('Goal blocked attention boundary drift');
  const notify = `() => { notifyTerminal(ctx.ui, reason, "warning"); this.${event} }`;
  const replacement = transactional ? `this.afterSettingsCommit(ctx, goal.id, ${notify});` : `(${notify})();`;
  return source.slice(0, start) + replaceOnce(source.slice(start, end), anchor, replacement, 'automatic fifth-stall attention') + source.slice(end);
}

// Apply the copy-only outcome after the owned-progress transform so exact
// previously prepared sources can gain it without rerunning that transform.
function patchProgressActivationRuntime(source) {
  if (isCompleteMarkedPatch(source, 'private progressRunActivation?', [
    'this.progressRunActivation = undefined;', 'this.progressRunActivation === goal.id', 'noteGoalProgressActivation(goalId: string)',
  ], 'Goal progress activation runtime')) return source;
  let patched = replaceOnce(source, '\tunrelatedCustomRun = false;', `\t// undefined: no run; null: started, with no Goal activation yet.
\tprivate progressRunActivation?: string | null;
\tunrelatedCustomRun = false;

\tstartProgressRun() {
\t\tthis.progressRunActivation = null;
\t}

\tnoteGoalProgressActivation(goalId: string) {
\t\tif (this.progressRunActivation !== undefined && !this.unrelatedCustomRun && this.agentRunGoalId !== null) {
\t\t\tthis.progressRunActivation = goalId;
\t\t}
\t}`, 'in-flight Goal activation state');
  patched = replaceOnce(patched, '\tclearAgentRun() {\n\t\tthis.agentRunProgress = undefined;',
    '\tclearAgentRun() {\n\t\tthis.agentRunProgress = undefined;\n\t\tthis.progressRunActivation = undefined;', 'clear activation state');
  return replaceOnce(patched,
    '\t\tif (this.agentRunGoalId !== goal.id || !this.ownsWorkflow(goal)) return "current run does not own the active Goal workflow";',
    `\t\tif (this.agentRunGoalId !== goal.id || !this.ownsWorkflow(goal)) {
\t\t\tif (this.ownsWorkflow(goal) && ctx.sessionManager === this.workflowSession && !this.unrelatedCustomRun &&
\t\t\t\tthis.agentRunGoalId !== null && this.progressRunActivation === goal.id) return "activated-during-run";
\t\t\treturn "current run does not own the active Goal workflow";
\t\t}`, 'same-session activation defers reporting');
}

function patchProgressActivationLifecycle(source) {
  const start = '\t\truntime.startProgressRun();\n\t\truntime.beginRecoveryRunIfNeeded(_ctx);';
  if (isCompleteMarkedPatch(source, 'runtime.startProgressRun();', [start], 'Goal progress activation lifecycle')) return source;
  return replaceOnce(source, '\t\truntime.beginRecoveryRunIfNeeded(_ctx);', start, 'mark progress run start');
}

function patchProgressActivationTools(source) {
  const call = '\t\t\tconst rejection = runtime.reportGoalProgress(ctx, params.goal_id, params.state, params.evidence);';
  if (!isCompleteMarkedPatch(source, 'rejection === "activated-during-run"', [call, 'The next Goal turn will run under it.'], 'Goal progress activation result')) {
    source = replaceOnce(source, call, `${call}
\t\t\tif (rejection === "activated-during-run") {
\t\t\t\treturn { content: toolContent("The Goal is active. Nothing failed. The next Goal turn will run under it.") };
\t\t\t}`, 'neutral activation result');
  }
  const ownership = 'rejection === "current run does not own the active Goal workflow"';
  if (isCompleteMarkedPatch(source, ownership, ['ctx.ui.notify(message, "warning")'], 'Goal progress ownership warning')) return source;
  const result = 'rejection ? "goal_progress rejected: " + rejection + "." : "Goal progress recorded: " + params.state + "."';
  return replaceOnce(source, `\t\t\treturn { content: toolContent(${result}) };`, `\t\t\tconst message = ${result};
\t\t\tif (${ownership}) {
\t\t\t\ttry { ctx.ui.notify(message, "warning"); } catch { /* Notification delivery must not change the denial. */ }
\t\t\t}
\t\t\treturn { content: toolContent(message) };`, 'Goal progress ownership warning');
}

function preserveProgressActivationOnRetry(source) {
  const marker = 'CODEFLARE_GOAL_PROGRESS_ACTIVATION_RETRY';
  const finish = '\t\tthis.clearAgentRun(true);\n\t\treturn run;';
  const clear = '\t\tif (!preserveProgressActivation) this.endProgressRun();';
  if (isCompleteMarkedPatch(source, marker, [finish, clear, 'this.progressRunActivation ??= null;'], 'Goal progress activation retry runtime')) return source;
  let patched = replaceOnce(source, '\t\tthis.clearAgentRun();\n\t\treturn run;', finish, 'preserve activation at attempt end');
  patched = replaceOnce(patched,
    '\tclearAgentRun() {\n\t\tthis.agentRunProgress = undefined;\n\t\tthis.progressRunActivation = undefined;',
    `\tclearAgentRun(preserveProgressActivation = false) { // ${marker}
\t\tthis.agentRunProgress = undefined;
${clear}`, 'clear activation on session reset');
  return replaceOnce(patched, '\tstartProgressRun() {\n\t\tthis.progressRunActivation = null;\n\t}', `\tstartProgressRun() {
\t\tthis.progressRunActivation ??= null;
\t}

\tendProgressRun() {
\t\tthis.progressRunActivation = undefined;
\t}`, 'retain activation at retry start');
}

function clearProgressActivationAtTurnBoundary(source) {
  const marker = 'CODEFLARE_GOAL_PROGRESS_ACTIVATION_BOUNDARY';
  const before = '\tpi.on("before_agent_start", (event, ctx) => {\n';
  const settled = /\tpi\.on\("agent_settled", \(_?event, ctx\) => \{\n/.exec(source)?.[0];
  const clear = '\t\truntime.endProgressRun();';
  if (!settled) throw new Error('Goal progress settlement boundary drift');
  if (isCompleteMarkedPatch(source, marker, [before + clear, settled + clear], 'Goal progress activation cleanup')) return source;
  const patched = replaceOnce(source, before, `${before}${clear} // ${marker}\n`, 'clear activation before fresh prompt');
  return replaceOnce(patched, settled, `${settled}${clear}\n`, 'clear activation on settlement');
}

const GOAL_WORKFLOW_RUNTIME = [
  '\tprivate publishGoalState(snapshot: GoalStateSnapshot) {',
  `	// Observe native transitions after their persistence / settings commit.
	reportCodeflareWorkflowState(status?: GoalStateSnapshotStatus) {
		if (!this.workflowSession) return;
		const state = status === "active" ? "active" : status && status !== "cleared" && isResumableGoalStatus(status) ? "resumable" : "none";
		try { this.pi.events.emit("codeflare:workflow:goal", { session: this.workflowSession, state }); } catch {}
	}

	private publishGoalState(snapshot: GoalStateSnapshot) {`,
];
const GOAL_WORKFLOW_COMMIT = [
  '\t\t\tthis.goalStateSink?.(snapshot);',
  '\t\t\tthis.reportCodeflareWorkflowState(snapshot.status);\n\t\t\tthis.goalStateSink?.(snapshot);',
];
const goalWorkflowLifecycle = shutdown => [
  shutdown,
  `	const reportCodeflareBranchState = (_event: unknown, ctx: Parameters<typeof loadGoalStateFromSession>[0]) => {
		runtime.reportCodeflareWorkflowState(loadGoalStateFromSession(ctx).goal?.status);
	};
	pi.on("session_start", reportCodeflareBranchState);
	pi.on("session_tree", reportCodeflareBranchState);

${shutdown}`,
];

// The optional per-manager gate never supplies a verdict here. Native Goal
// ownership, stale-ID and summary validation run first. The Validator tool_call
// guard separately rejects mixed or nested completion calls before execution.
const GOAL_VALIDATION_RUNTIME = [
  ['\tcanRecordGoalUsage(goalId?: string) {',
  `	// Only Validator can wake a final check. A verdict may land between the
	// terminating tool result and agent_end, so remember the held run as well.
	validationWaitGoalId?: string;

	validationGate() {
		const key = Symbol.for("codeflare.pi.validatorGate");
		type Gate = { pending(): boolean; waiting(): boolean; hold(id: string): boolean };
		const gates = (globalThis as typeof globalThis & { [key]?: WeakMap<object, Gate> })[key];
		return this.workflowSession && gates?.get(this.workflowSession);
	}

	deferForValidation(ctx: StatusContext, goalId: string) {
		const gate = this.validationGate();
		if (!gate?.pending()) return;
		if (ctx.sessionManager !== this.workflowSession || this.agentRunGoalId !== goalId ||
			!this.ownsWorkflow() || !gate.hold(goalId)) return "pending";
		this.validationWaitGoalId = goalId;
		this.cancelContinuationWork();
		return "waiting";
	}

	canRecordGoalUsage(goalId?: string) {`],
  ['\t\tif (!preserveProgressActivation) this.endProgressRun();',
  `		this.validationWaitGoalId = undefined;
		if (!preserveProgressActivation) this.endProgressRun();`],
];
const GOAL_VALIDATION_TOOLS = [
  ['\t\t\truntime.clearGoalWaitTimer();\n\t\t\truntime.activeGoal = transitionGoal(completedGoal, "complete");',
  `			const validation = runtime.deferForValidation(ctx, completedGoal.id);
			if (validation) {
				const waiting = validation === "waiting";
				return {
					content: toolContent(waiting
						? "Waiting for final Todo validation. The Goal stays active; do not poll."
						: "Goal completion rejected: Todo validation is outstanding. Check reopened tasks and continue available work."),
					details: completionDetails(goal, requestedGoalId, summary),
					terminate: waiting || completingDuringBudgetWrapUp || undefined,
				};
			}

			runtime.clearGoalWaitTimer();
			runtime.activeGoal = transitionGoal(completedGoal, "complete");`],
];
const GOAL_VALIDATION_LIFECYCLE = [
  ['\t\tconst run = runtime.finishAgentRun(); // CODEFLARE_GOAL_EXPLICIT_PROGRESS',
  `		const validationWait = runtime.validationWaitGoalId !== undefined && runtime.validationWaitGoalId === runtime.activeGoal?.id
			|| runtime.validationGate()?.waiting();
		const run = runtime.finishAgentRun(); // CODEFLARE_GOAL_EXPLICIT_PROGRESS`],
  ['\t\tif (finalAssistant?.stopReason !== "error") runtime.clearGoalRecoveryForGoal(goalId);',
  `		if (validationWait && finalAssistant?.stopReason !== "error") {
			runtime.cancelContinuationWork();
			runtime.persistGoal(runtime.activeGoal);
			runtime.updateStatus(ctx, runtime.activeGoal);
			return;
		}
		if (finalAssistant?.stopReason !== "error") runtime.clearGoalRecoveryForGoal(goalId);`],
];

function patchWorkflowObservation(source, replacements) {
  return replacements.reduce((result, [anchor, patched]) => result.includes(patched) ? result
    : replaceOnce(result, anchor, patched, 'Goal workflow observation'), source);
}

// Pure source preparation is shared with the reviewed artifact-metadata step;
// it never imports or executes the upstream package.
export function preparePiGoalSources(originals, workflowObservation = false) {
  // Retain the parent patch's unchanged security/layout anchors on repeat
  // preparation too; the progress marker is not a bypass for those checks.
  const progress = (source, prepare, transform) => transform(prepare(source));
  const lifecycle = patchProgressActivationLifecycle(progress(originals.lifecycle, patchPiGoalLifecycleSource, patchProgressLifecycle));
  const runtime = preserveProgressActivationOnRetry(patchProgressActivationRuntime(progress(originals.runtime,
    source => patchPiGoalStatusSource(patchPiGoalRuntimeSource(source)), patchProgressRuntime)));
  // The reviewed 0.55 lifecycle exposes the typed custom-run boundary.
  const supportsHiddenGoalMessages = lifecycle.includes('new ContinuationGuard(runtime)') || lifecycle.includes('const continuationGoalId = continuation?.goalId;');
  const prepared = {
    commands: patchGoalReplacement(patchProgressActivationCommands(patchPiGoalCommandsSource(originals.commands))),
    goal: patchPiGoalEntrypointSource(originals.goal),
    lifecycle: clearProgressActivationAtTurnBoundary(supportsHiddenGoalMessages
      ? patchHiddenOwnedPromptLifecycle(patchHiddenReminderLifecycle(lifecycle)) : lifecycle),
    prompts: progress(originals.prompts, patchPiGoalPromptsSource, patchProgressPrompts),
    runtime: patchGoalBlockedAttention(supportsHiddenGoalMessages ? patchHiddenOwnedPromptRuntime(patchHiddenReminderRuntime(runtime)) : runtime, 'runtime'),
    settings: progress(originals.settings, patchPiGoalSettingsSource, patchProgressSettings),
    toolPolicy: progress(originals.toolPolicy, patchPiGoalToolPolicySource, patchProgressToolPolicy),
    tools: patchGoalBlockedAttention(patchProgressActivationTools(patchProgressTools(originals.tools)), 'tools'),
    safety: patchProgressSafety(originals.safety),
    persistence: patchProgressPersistence(originals.persistence),
  };
  if (workflowObservation) {
    prepared.runtime = patchWorkflowObservation(prepared.runtime, [GOAL_WORKFLOW_RUNTIME, GOAL_WORKFLOW_COMMIT, ...GOAL_VALIDATION_RUNTIME]);
    prepared.lifecycle = patchWorkflowObservation(prepared.lifecycle, [goalWorkflowLifecycle(shutdownAnchor(lifecycle)), ...GOAL_VALIDATION_LIFECYCLE]);
    prepared.tools = patchWorkflowObservation(prepared.tools, GOAL_VALIDATION_TOOLS);
  }
  return prepared;
}

export function patchPiGoalDirectory(expectedVersion, directory) {
  if (!expectedVersion || !directory) {
    throw new Error('expected version and package directory are required');
  }
  if (!SUPPORTED_PI_GOAL_VERSIONS.includes(expectedVersion)) {
    throw new Error(
      `review-control patch supports only pi-goal ${SUPPORTED_PI_GOAL_VERSIONS.join(' or ')}; received ${expectedVersion}`,
    );
  }

  const sessionSourceName = 'lifecycle';
  const paths = {
    packageJson: join(directory, 'package.json'),
    commands: join(directory, 'src', 'commands.ts'),
    goal: join(directory, 'src', 'goal.ts'),
    [sessionSourceName]: join(directory, 'src', `${sessionSourceName}.ts`),
    prompts: join(directory, 'src', 'prompts.ts'),
    runtime: join(directory, 'src', 'runtime.ts'),
    settings: join(directory, 'src', 'settings.ts'),
    toolPolicy: join(directory, 'src', 'tool-policy.ts'),
    tools: join(directory, 'src', 'tools.ts'),
    safety: join(directory, 'src', 'safety.ts'),
    persistence: join(directory, 'src', 'persistence.ts'),
  };
  if (Object.values(paths).some((path) => !existsSync(path))) {
    throw new Error(`${directory}: pi-goal package layout is incomplete for ${expectedVersion}`);
  }

  const workflowProfile = WORKFLOW_REVIEWED_GOAL[expectedVersion];
  const workflowObservation = workflowProfile !== undefined;
  const reviewed = workflowProfile ?? ((expectedVersion === '0.55.0' || expectedVersion === '0.55.1') ? REVIEWED_0550 : expectedVersion === '0.54.15' ? REVIEWED_05415 : undefined);
  if (reviewed) {
    const info = lstatSync(paths.packageJson);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Unsafe Goal package manifest');
    validateReviewedGoal(directory, reviewed);
  }
  let packageManifest;
  try {
    packageManifest = JSON.parse(readFileSync(paths.packageJson, 'utf8'));
  } catch (error) {
    throw new Error(
      `${paths.packageJson}: cannot read pi-goal version: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (packageManifest.version !== expectedVersion) {
    throw new Error(`pi-goal ${packageManifest.version ?? 'missing'} != expected ${expectedVersion}`);
  }
  if (reviewed && packageManifest.name !== '@narumitw/pi-goal') {
    throw new Error('Goal package identity mismatch');
  }
  if (reviewed?.['templates/summary.md'] && packageManifest.imports?.['#summary-template'] !== './templates/summary.md') {
    throw new Error('Unsupported Goal summary template mapping');
  }
  const declaredEntrypoints = packageManifest.pi?.extensions;
  const entrypointIsSupported = Array.isArray(declaredEntrypoints)
    && declaredEntrypoints.length === 1
    && (declaredEntrypoints[0] === './dist/index.ts' || declaredEntrypoints[0] === './src/index.ts');
  if (!entrypointIsSupported) {
    throw new Error(`${directory}: pi-goal ${expectedVersion} declares an unsupported Pi extension entrypoint`);
  }
  const patchedPackageManifest = `${JSON.stringify({
    ...packageManifest,
    pi: { ...packageManifest.pi, extensions: ['./src/index.ts'] },
  }, null, '\t')}\n`;

  const originals = {
    commands: readFileSync(paths.commands, 'utf8'),
    goal: readFileSync(paths.goal, 'utf8'),
    [sessionSourceName]: readFileSync(paths[sessionSourceName], 'utf8'),
    prompts: readFileSync(paths.prompts, 'utf8'),
    runtime: readFileSync(paths.runtime, 'utf8'),
    settings: readFileSync(paths.settings, 'utf8'),
    toolPolicy: readFileSync(paths.toolPolicy, 'utf8'),
    tools: readFileSync(paths.tools, 'utf8'),
    safety: readFileSync(paths.safety, 'utf8'),
    persistence: readFileSync(paths.persistence, 'utf8'),
  };
  // These reviewed releases use two-space indentation. Round-trip only
  // leading indentation through the existing exact, fail-closed patch anchors.
  if (expectedVersion === '0.54.8' || expectedVersion === '0.54.11' || expectedVersion === '0.54.13' || expectedVersion === '0.54.15' || expectedVersion === '0.55.0' || expectedVersion === '0.55.1' || workflowObservation) {
    for (const name of Object.keys(originals)) {
      originals[name] = originals[name].replace(/^(?:  )+/gm, (indent) => '\t'.repeat(indent.length / 2));
    }
  }
  const patched = preparePiGoalSources(originals, workflowObservation);

  const markers = {
    commands: COMMANDS_PATCH_MARKER,
    goal: GOAL_ENTRYPOINT_PATCH_MARKER,
    [sessionSourceName]: PATCH_MARKER,
    prompts: PROMPTS_PATCH_MARKER,
    runtime: RUNTIME_PATCH_MARKER,
    settings: SETTINGS_PATCH_MARKER,
    toolPolicy: TOOL_POLICY_PATCH_MARKER,
    tools: PROGRESS_MARKER,
    safety: PROGRESS_MARKER,
    persistence: PROGRESS_MARKER,
  };
  for (const [name, marker] of Object.entries(markers)) {
    if (!patched[name].includes(marker)) {
      throw new Error(`${directory}: ${name} patch marker ${marker} is missing`);
    }
  }

  if (reviewed) {
    for (const [name, source] of Object.entries(patched)) {
      const bytes = source.replace(/^\t+/gm, (indent) => '  '.repeat(indent.length));
      const digests = reviewed[`src/${name === 'toolPolicy' ? 'tool-policy' : name}.ts`];
      if (createHash('sha256').update(bytes).digest('hex') !== digests.at(-1)) {
        throw new Error(`Goal prepared source digest changed: ${name}`);
      }
    }
  }
  writeFileSync(paths.packageJson, patchedPackageManifest);
  for (const name of Object.keys(patched)) {
    const source = expectedVersion === '0.54.8' || expectedVersion === '0.54.11' || expectedVersion === '0.54.13' || expectedVersion === '0.54.15' || expectedVersion === '0.55.0' || expectedVersion === '0.55.1' || workflowObservation
      ? patched[name].replace(/^\t+/gm, (indent) => '  '.repeat(indent.length))
      : patched[name];
    writeFileSync(paths[name], source);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    patchPiGoalDirectory(process.argv[2], process.argv[3]);
  } catch (error) {
    console.error(`[patch-pi-goal] FATAL: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
